/**
 * The engine (`BCLIBCFFI_Engine`) and the dense trajectory (`BCLIBCFFI_TrajSeq`) of bclibc's C ABI v3, as JavaScript
 * classes: handle lifetime, the upload of the config and the shot before every operation, and the results copied out of
 * the module's memory.
 *
 * Rules followed here (they are the ones of the header, and of the finished Python wrapper py_ballisticcalc_ctypes):
 *  - an engine handle is destroyed exactly once: by `close()` or, if that was not called, by a `FinalizationRegistry`
 *    (the safety net; the registry holds the handle, never the engine). A use after `close()` is an error that says so,
 *    and nothing reaches the library with a destroyed handle. A failed `engine_create` leaves nothing to destroy.
 *  - the rows `engine_integrate` returns are borrowed from the engine (valid until its next `integrate` or destroy), and
 *    the steps of a `TrajSeq` are borrowed from it (valid until the next `append`, `integrate` into it, or destroy): both
 *    are copied into JavaScript objects before anything else runs, and a `TrajSeq` made for one call is always destroyed
 *    (also on an error).
 *  - the config and the shot are set again before every operation (the engine keeps no state of ours), the method first
 *    (it resets the tolerances of an adaptive one), then the tolerances, then the config, then the shot.
 *  - indices and enums travel as int32: an index is clamped, an enum that does not fit is a RangeError.
 *  - the message of an `engine_*` operation loses the core's kind prefix; every other call's message is verbatim.
 */

import { Arena, BclibcExports, clampIndex, pythonFloatRepr, runThenCleanup, Status, toInt32 } from "./abi";
import { Runtime } from "./runtime";
import type {
    _BaseTrajData,
    _HitOutput,
    _Interception,
    _MaxRangeResult,
    _ShotPropsInput,
    _TrajectoryData,
    _TrajectoryRequest,
    _ZeroPointResult,
} from "./types";
import { BclibcError, InvalidArgumentError, SolverRuntimeError } from "../exceptions";

export const APEX_IS_MAX_RANGE_RADIANS = 0.0003;
export const ALLOWED_ZERO_ERROR_FEET = 1e-2;

const TRAJ_FLAG_APEX = 16;
const ADAPTIVE_METHODS = [3, 4, 5]; // CASH_KARP, DOPRI, TSITOURAS (BCLIBCFFI_IntegrationMethod)
const DEFAULT_TOLERANCE = 1e-6;
/** The base step of each method (`DEFAULT_TIME_STEP` of the Python engines): RK4, Euler (feet), Verlet, then the adaptive ones. */
export const DEFAULT_TIME_STEP: Record<number, number> = { 0: 0.0025, 1: 0.5, 2: 0.001, 3: 0.0025, 4: 0.0025, 5: 0.0025 };

/**
 * The check of `_calc_step` of py_ballisticcalc_ctypes, before anything is set: `set_shot` replaces a step that is NaN or not
 * positive by the method's default, which would hide a bad `stepMultiplier`. NaN is a SolverRuntimeError with the text of a
 * non-finite integration, 0 or less is a ValueError (an `InvalidArgumentError` here). An unknown method has no base step: the
 * library answers it.
 */
function checkCalcStep(method: number, stepMultiplier: number): void {
    const base = DEFAULT_TIME_STEP[method];
    if (base === undefined) return;
    const step = base * stepMultiplier;
    if (Number.isNaN(step)) {
        throw new SolverRuntimeError(
            "Non-finite integration state (NaN or Inf in position or velocity): check the shot, atmosphere and configuration inputs"
        );
    }
    if (step <= 0) {
        throw new InvalidArgumentError(
            `DEFAULT_TIME_STEP (times cStepMultiplier) must be positive, got ${pythonFloatRepr(step)}`
        );
    }
}

/**
 * The checks of the tolerance setters of the adaptive engines of py_ballisticcalc_ctypes (`ValueError`, an `InvalidArgumentError`
 * here, with the same text): relative finite and positive, then absolute finite and non-negative. They are made before anything
 * is set, so the message is the Python one (the library's own check, which names the method, is behind them).
 */
export function checkRelativeTolerance(value: number): void {
    if (!Number.isFinite(value) || value <= 0) {
        throw new InvalidArgumentError("relative_tolerance must be finite and positive");
    }
}

export function checkAbsoluteTolerance(value: number): void {
    if (!Number.isFinite(value) || value < 0) {
        throw new InvalidArgumentError("absolute_tolerance must be finite and non-negative");
    }
}

/** What a finalizer needs of a handle: the exports and the handle, never the object that owns it. */
interface Held {
    ex: BclibcExports;
    handle: number;
}

/** Destroys the handle once: a second call (the finalizer after `close()`, or twice) does nothing. */
export function destroyEngine(held: Held): void {
    const handle = held.handle;
    held.handle = 0;
    if (handle) held.ex.BCLIBCFFI_engine_destroy(handle);
}

export function destroyTrajSeq(held: Held): void {
    const handle = held.handle;
    held.handle = 0;
    if (handle) held.ex.BCLIBCFFI_traj_seq_destroy(handle);
}

// FinalizationRegistry is ES2021 and the package targets ES2020: it is looked up at run time (a host without it has no
// safety net, `close()` / `destroy()` still work).
interface Registry {
    register(target: object, held: Held, token?: object): void;
    unregister(token: object): void;
}
type RegistryConstructor = new (cleanup: (held: Held) => void) => Registry;
const makeRegistry = (cleanup: (held: Held) => void): Registry | undefined => {
    const Registry = (globalThis as { FinalizationRegistry?: RegistryConstructor })
        .FinalizationRegistry;
    return Registry ? new Registry(cleanup) : undefined;
};

const engineRegistry = makeRegistry(destroyEngine);
const seqRegistry = makeRegistry(destroyTrajSeq);

/** Reads the pointer a call wrote at `at` (a pointer is 4 bytes in wasm32). */
const readPointer = (arena: Arena, at: number): number => arena.view().getUint32(at, true);

/** A dense trajectory: a `BCLIBCFFI_TrajSeq` owned by the module, destroyed once by `destroy()` or when collected. */
export class TrajSeq {
    private readonly held: Held;

    private constructor(
        private readonly rt: Runtime,
        handle: number
    ) {
        this.held = { ex: rt.ex, handle };
        seqRegistry?.register(this, this.held, this.held);
    }

    static create(rt: Runtime): TrajSeq {
        return rt.memory.withArena((arena) => {
            const out = arena.alloc(4);
            const err = arena.alloc(rt.L.error.size);
            rt.check(arena, err, rt.ex.BCLIBCFFI_traj_seq_create(out, err));
            const handle = readPointer(arena, out);
            if (!handle)
                throw new BclibcError(
                    "BCLIBCFFI_traj_seq_create returned no handle",
                    "runtime",
                    Status.RUNTIME
                );
            return new TrajSeq(rt, handle);
        });
    }

    /** The handle, for a call into the module: an error if the sequence was destroyed. */
    get handle(): number {
        if (!this.held.handle) throw new Error("trajectory sequence is destroyed");
        return this.held.handle;
    }

    get destroyed(): boolean {
        return this.held.handle === 0;
    }

    destroy(): void {
        seqRegistry?.unregister(this.held);
        destroyTrajSeq(this.held);
    }

    get length(): number {
        return this.rt.ex.BCLIBCFFI_traj_seq_length(this.handle);
    }

    append(step: _BaseTrajData): void {
        const rt = this.rt;
        rt.memory.withArena((arena) => {
            const p = arena.alloc(rt.L.baseTraj.size);
            const err = arena.alloc(rt.L.error.size);
            rt.writeBaseTraj(arena.view(), p, step);
            rt.check(arena, err, rt.ex.BCLIBCFFI_traj_seq_append(this.handle, p, err));
        });
    }

    /** The steps, copied out of the module (the module's view of them is borrowed: valid until the next append/destroy). */
    toArray(): _BaseTrajData[] {
        const rt = this.rt;
        return rt.memory.withArena((arena) => {
            const countPtr = arena.alloc(4);
            const data = rt.ex.BCLIBCFFI_traj_seq_data(this.handle, countPtr);
            const count = arena.view().getInt32(countPtr, true);
            return rt.readRows(arena.view(), data, count, rt.L.baseTraj.size, (v, at) =>
                rt.readBaseTraj(v, at)
            );
        });
    }

    /** The step at `idx` (a negative index counts from the end, normalised once by the library). */
    get(idx: number): _BaseTrajData {
        return this.one((arena, out, err) =>
            this.rt.ex.BCLIBCFFI_traj_seq_get(this.handle, clampIndex(idx), out, err)
        );
    }

    interpolateAt(idx: number, key: number, value: number): _BaseTrajData {
        return this.one((arena, out, err) =>
            this.rt.ex.BCLIBCFFI_traj_seq_interpolate_at(
                this.handle,
                clampIndex(idx),
                toInt32("key", key),
                value,
                out,
                err
            )
        );
    }

    getAt(key: number, value: number, startFromTime = 0): _BaseTrajData {
        return this.one((arena, out, err) =>
            this.rt.ex.BCLIBCFFI_traj_seq_get_at(
                this.handle,
                toInt32("key", key),
                value,
                startFromTime,
                out,
                err
            )
        );
    }

    getAtSlantHeight(lookAngleRad: number, value: number): _BaseTrajData {
        return this.one((arena, out, err) =>
            this.rt.ex.BCLIBCFFI_traj_seq_get_at_slant_height(
                this.handle,
                lookAngleRad,
                value,
                out,
                err
            )
        );
    }

    private one(call: (arena: Arena, out: number, err: number) => number): _BaseTrajData {
        const rt = this.rt;
        return rt.memory.withArena((arena) => {
            const out = arena.alloc(rt.L.baseTraj.size);
            const err = arena.alloc(rt.L.error.size);
            rt.check(arena, err, call(arena, out, err));
            return rt.readBaseTraj(arena.view(), out);
        });
    }
}

/** An engine of the module. One engine is used by one call at a time (JavaScript is single-threaded: no lock). */
export class Engine {
    private readonly held: Held;

    private constructor(
        private readonly rt: Runtime,
        handle: number
    ) {
        this.held = { ex: rt.ex, handle };
        engineRegistry?.register(this, this.held, this.held);
    }

    /** `engine_create`. On a failure it throws and nothing is registered, so there is nothing to destroy later. */
    static create(rt: Runtime): Engine {
        return rt.memory.withArena((arena) => {
            const out = arena.alloc(4);
            const err = arena.alloc(rt.L.error.size);
            rt.check(arena, err, rt.ex.BCLIBCFFI_engine_create(out, err));
            const handle = readPointer(arena, out);
            if (!handle)
                throw new BclibcError(
                    "BCLIBCFFI_engine_create returned no handle",
                    "runtime",
                    Status.RUNTIME
                );
            return new Engine(rt, handle);
        });
    }

    /** Destroys the native engine. Idempotent; a later operation is an error. */
    close(): void {
        engineRegistry?.unregister(this.held);
        destroyEngine(this.held);
    }

    get closed(): boolean {
        return this.held.handle === 0;
    }

    /** The handle for a call into the module. */
    private get handle(): number {
        if (!this.held.handle) throw new Error("engine is closed");
        return this.held.handle;
    }

    // --- set-up (the message of these calls is verbatim) ---------------------------------------------------------

    /**
     * The step multiplier is checked, then the method is set, then the tolerances of an adaptive method (`set_method` resets
     * them to 1e-6; they are the config's, or the request's over them, on EVERY operation, as in the Python adaptive
     * engines), then the config, then the shot: the shot's `calc_step` is NaN, which `set_shot` resolves to the method
     * default times `cStepMultiplier` with the method and config just set.
     */
    private upload(
        props: _ShotPropsInput,
        override?: { relative_tolerance?: number; absolute_tolerance?: number }
    ): void {
        const rt = this.rt;
        const h = this.handle;
        const method = toInt32("method", props.method);
        const maxIterations = toInt32("maxIterations", props.config.maxIterations);
        checkCalcStep(method, props.config.stepMultiplier);
        const rtol = override?.relative_tolerance ?? props.config.relativeTolerance ?? DEFAULT_TOLERANCE;
        const atol = override?.absolute_tolerance ?? props.config.absoluteTolerance ?? DEFAULT_TOLERANCE;
        if (ADAPTIVE_METHODS.includes(method)) {
            checkRelativeTolerance(rtol);
            checkAbsoluteTolerance(atol);
        }
        rt.memory.withArena((arena) => {
            const err = arena.alloc(rt.L.error.size);
            rt.check(arena, err, rt.ex.BCLIBCFFI_engine_set_method(h, method, err));
            if (ADAPTIVE_METHODS.includes(method)) {
                rt.check(arena, err, rt.ex.BCLIBCFFI_engine_set_tolerances(h, rtol, atol, err));
            }
            const cfg = arena.alloc(rt.L.config.size);
            rt.writeConfig(arena.view(), cfg, { ...props.config, maxIterations });
            rt.check(arena, err, rt.ex.BCLIBCFFI_engine_set_config(h, cfg, err));
            const shot = rt.writeShot(arena, props);
            rt.check(arena, err, rt.ex.BCLIBCFFI_engine_set_shot(h, shot, err));
        });
    }

    /** The accepted/rejected steps of the integrator's last run (`engine_get_step_stats`). */
    stepStats(): { integration_step_count: number; accepted: number; rejected: number } {
        const rt = this.rt;
        const h = this.handle;
        return rt.memory.withArena((arena) => {
            const out = arena.alloc(rt.L.stepStats.size);
            const err = arena.alloc(rt.L.error.size);
            rt.check(arena, err, rt.ex.BCLIBCFFI_engine_get_step_stats(h, out, err));
            const v = arena.view();
            const s = rt.L.stepStats;
            return {
                integration_step_count: v.getInt32(out + s.integration_step_count, true),
                accepted: v.getInt32(out + s.accepted, true),
                rejected: v.getInt32(out + s.rejected, true),
            };
        });
    }

    /** `engine_get_method`. */
    get method(): number {
        return this.rt.ex.BCLIBCFFI_engine_get_method(this.handle);
    }

    // --- operations (the message loses the core's kind prefix) ---------------------------------------------------

    /**
     * `engine_integrate`: the records, the termination reason, and with `request.dense_output` the accepted steps of the
     * integrator (a `TrajSeq` of this call, destroyed before returning) and, for an adaptive method, their statistics.
     * Everything is copied out before the call returns: a second `integrate` does not change a result already returned.
     */
    integrate(props: _ShotPropsInput, request: _TrajectoryRequest): _HitOutput {
        const rt = this.rt;
        const h = this.handle;
        const flags = toInt32("filter_flags", request.filter_flags);
        const adaptive = ADAPTIVE_METHODS.includes(props.method);
        const dense = request.dense_output ? TrajSeq.create(rt) : null;
        return runThenCleanup(() => {
            this.upload(props, request);
            const { trajectory, reason } = rt.memory.withArena((arena) => {
                const records = arena.alloc(4);
                const count = arena.alloc(4);
                const reasonPtr = arena.alloc(4);
                const err = arena.alloc(rt.L.error.size);
                const status = rt.ex.BCLIBCFFI_engine_integrate(
                    h,
                    request.range_limit_ft,
                    request.range_step_ft,
                    request.time_step,
                    flags,
                    dense ? dense.handle : 0,
                    records,
                    count,
                    reasonPtr,
                    err
                );
                rt.check(arena, err, status, true);
                // the rows are the engine's until its next integrate: copy them before anything else runs
                const v = arena.view();
                return {
                    trajectory: rt.readRows(
                        v,
                        v.getUint32(records, true),
                        v.getInt32(count, true),
                        rt.L.traj.size,
                        (view, at) => rt.readTraj(view, at)
                    ),
                    reason: v.getInt32(reasonPtr, true),
                };
            });
            // A successful integration ends with 1..4; 0 (no terminate), 5 (a handler's stop) and anything else is an error.
            if (reason < 1 || reason > 4) {
                throw new BclibcError(
                    `Unexpected termination reason ${reason} of a successful integration`,
                    "runtime",
                    Status.RUNTIME
                );
            }
            const out: _HitOutput = {
                trajectory,
                dense_trajectory: dense ? dense.toArray() : [],
                reason: reason as _HitOutput["reason"],
            };
            // the steps of this integration: the accepted ones of an adaptive method, the steps taken by a fixed-step one
            const stats = this.stepStats();
            out.integration_step_count = stats.integration_step_count;
            if (adaptive) out.step_stats = { accepted: stats.accepted, rejected: stats.rejected };
            return out;
        }, () => dense?.destroy());
    }

    /** `engine_integrate_at`: integrates until `key` reaches `value`: the interpolated step and its full record. */
    integrateAt(props: _ShotPropsInput, key: number, value: number): _Interception {
        const rt = this.rt;
        const h = this.handle;
        const k = toInt32("key", key);
        this.upload(props);
        return rt.memory.withArena((arena) => {
            const raw = arena.alloc(rt.L.baseTraj.size);
            const full = arena.alloc(rt.L.traj.size);
            const err = arena.alloc(rt.L.error.size);
            rt.check(
                arena,
                err,
                rt.ex.BCLIBCFFI_engine_integrate_at(h, k, value, raw, full, err),
                true
            );
            const v = arena.view();
            return { raw_data: rt.readBaseTraj(v, raw), full_data: rt.readTraj(v, full) };
        });
    }

    /** `engine_trajectory_data_from_base`: the full record of a step, with the shot's atmosphere, drag and Coriolis data. */
    trajectoryDataFromBase(
        props: _ShotPropsInput,
        step: _BaseTrajData,
        flag: number
    ): _TrajectoryData {
        this.upload(props);
        return this.fromBase(step, flag);
    }

    private fromBase(step: _BaseTrajData, flag: number): _TrajectoryData {
        const rt = this.rt;
        const h = this.handle;
        const f = toInt32("flag", flag);
        return rt.memory.withArena((arena) => {
            const raw = arena.alloc(rt.L.baseTraj.size);
            const out = arena.alloc(rt.L.traj.size);
            const err = arena.alloc(rt.L.error.size);
            rt.writeBaseTraj(arena.view(), raw, step);
            rt.check(
                arena,
                err,
                rt.ex.BCLIBCFFI_engine_trajectory_data_from_base(h, raw, f, out, err)
            );
            return rt.readTraj(arena.view(), out);
        });
    }

    /** `engine_find_apex`, as a full record flagged APEX. */
    findApex(props: _ShotPropsInput): _TrajectoryData {
        const rt = this.rt;
        const h = this.handle;
        this.upload(props);
        const apex = rt.memory.withArena((arena) => {
            const out = arena.alloc(rt.L.baseTraj.size);
            const err = arena.alloc(rt.L.error.size);
            rt.check(arena, err, rt.ex.BCLIBCFFI_engine_find_apex(h, out, err), true);
            return rt.readBaseTraj(arena.view(), out);
        });
        return this.fromBase(apex, TRAJ_FLAG_APEX);
    }

    /** `engine_find_max_range` over the elevations `lowAngleDeg`..`highAngleDeg`. */
    findMaxRange(
        props: _ShotPropsInput,
        lowAngleDeg: number,
        highAngleDeg: number
    ): _MaxRangeResult {
        const rt = this.rt;
        const h = this.handle;
        this.upload(props);
        return rt.memory.withArena((arena) => {
            const out = arena.alloc(rt.L.maxRange.size);
            const err = arena.alloc(rt.L.error.size);
            rt.check(
                arena,
                err,
                rt.ex.BCLIBCFFI_engine_find_max_range(
                    h,
                    lowAngleDeg,
                    highAngleDeg,
                    APEX_IS_MAX_RANGE_RADIANS,
                    out,
                    err
                ),
                true
            );
            const v = arena.view();
            return {
                max_range_ft: v.getFloat64(out + rt.L.maxRange.max_range_ft, true),
                angle_at_max_rad: v.getFloat64(out + rt.L.maxRange.angle_at_max_rad, true),
            };
        });
    }

    /** `engine_zero_angle_with_fallback` (Newton's method, Ridder's as the fallback): the total elevation, in radians. */
    findZeroAngle(props: _ShotPropsInput, distanceFt: number): number {
        const rt = this.rt;
        const h = this.handle;
        this.upload(props);
        return rt.memory.withArena((arena) => {
            const out = arena.alloc(8);
            const err = arena.alloc(rt.L.error.size);
            rt.check(
                arena,
                err,
                rt.ex.BCLIBCFFI_engine_zero_angle_with_fallback(
                    h,
                    distanceFt,
                    APEX_IS_MAX_RANGE_RADIANS,
                    ALLOWED_ZERO_ERROR_FEET,
                    out,
                    err
                ),
                true
            );
            return arena.view().getFloat64(out, true);
        });
    }

    /**
     * `engine_find_zero_angle` (Ridder's method, no Newton): `lofted` picks the higher arc (between the elevation of maximum
     * range and 89.9 degrees), else the low one. The total elevation, in radians: `find_zero_angle` of the Python engines.
     */
    findZeroAngleRidder(props: _ShotPropsInput, distanceFt: number, lofted: boolean): number {
        const rt = this.rt;
        const h = this.handle;
        this.upload(props);
        return rt.memory.withArena((arena) => {
            const out = arena.alloc(8);
            const err = arena.alloc(rt.L.error.size);
            rt.check(
                arena,
                err,
                rt.ex.BCLIBCFFI_engine_find_zero_angle(
                    h,
                    distanceFt,
                    lofted ? 1 : 0,
                    APEX_IS_MAX_RANGE_RADIANS,
                    ALLOWED_ZERO_ERROR_FEET,
                    out,
                    err
                ),
                true
            );
            return arena.view().getFloat64(out, true);
        });
    }

    /** `engine_find_zero_point` (Ridder's method; `lofted` as in `findZeroAngleRidder`): `find_zero_point` of the Python engines. */
    findZeroPointRidder(props: _ShotPropsInput, distanceFt: number, lofted: boolean): _ZeroPointResult {
        const rt = this.rt;
        const h = this.handle;
        this.upload(props);
        return rt.memory.withArena((arena) => {
            const out = arena.alloc(rt.L.zeroPoint.size);
            const err = arena.alloc(rt.L.error.size);
            rt.check(
                arena,
                err,
                rt.ex.BCLIBCFFI_engine_find_zero_point(
                    h,
                    distanceFt,
                    lofted ? 1 : 0,
                    APEX_IS_MAX_RANGE_RADIANS,
                    ALLOWED_ZERO_ERROR_FEET,
                    out,
                    err
                ),
                true
            );
            return this.readZeroPoint(arena.view(), out);
        });
    }

    private readZeroPoint(v: DataView, at: number): _ZeroPointResult {
        const z = this.rt.L.zeroPoint;
        return {
            angle_rad: v.getFloat64(at + z.angle_rad, true),
            point: this.rt.readTraj(v, at + z.point),
            has_point: v.getInt32(at + z.has_point, true) !== 0,
        };
    }

    /**
     * `engine_zero_point_with_fallback`: the total elevation and the terminal point of the zero-finding iteration.
     * `has_point` is false on a fast path (a close target, a vertical shot, ...): the angle is valid, `point` is zeros.
     */
    findZeroPoint(props: _ShotPropsInput, distanceFt: number): _ZeroPointResult {
        const rt = this.rt;
        const h = this.handle;
        this.upload(props);
        return rt.memory.withArena((arena) => {
            const out = arena.alloc(rt.L.zeroPoint.size);
            const err = arena.alloc(rt.L.error.size);
            rt.check(
                arena,
                err,
                rt.ex.BCLIBCFFI_engine_zero_point_with_fallback(
                    h,
                    distanceFt,
                    APEX_IS_MAX_RANGE_RADIANS,
                    ALLOWED_ZERO_ERROR_FEET,
                    out,
                    err
                ),
                true
            );
            return this.readZeroPoint(arena.view(), out);
        });
    }
}

/** An engine for one call: created, used, and closed whatever happens. */
export function withEngine<T>(rt: Runtime, fn: (engine: Engine) => T): T {
    const engine = Engine.create(rt);
    return runThenCleanup(() => fn(engine), () => engine.close());
}
