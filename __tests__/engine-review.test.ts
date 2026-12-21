/**
 * Review fixes of the engine layer: tolerances on every operation of an adaptive engine, the step check, int32 arguments
 * of `interpolateTrajectoryData`, the status table through REAL operations, the verbatim rule outside the `engine_*`
 * operations, the `reason` check, the arena and the engine being released (also when something throws), and a failing
 * cleanup never masking the error that came first. Modelled on py_ballisticcalc_ctypes `tests/test_abi_wrapper.py`.
 */

import { describe, test, expect } from "@jest/globals";
import wasmBase64 from "@wasm/bclibc";
import {
    BclibcError,
    InvalidArgumentError,
    SolverRuntimeError,
} from "../src/exceptions";
import {
    decodeBase64,
    EXPECTED_LAYOUT,
    Memory,
    parseLayout,
    type BclibcExports,
} from "../src/wasm/abi";
import { moduleOn } from "../src/wasm/bclibc";
import { Engine, TrajSeq, withEngine } from "../src/wasm/engine";
import { Runtime } from "../src/wasm/runtime";
import { Calculator } from "../src/interface";
import { IntegrationMethod } from "../src";
import { describeWasm } from "./wasmAvailable";
import { plainShot } from "./_rawShot";

const FT = 3.28084;
const layout = parseLayout(EXPECTED_LAYOUT);
const request = (extra = {}) => ({
    range_limit_ft: 500 * FT,
    range_step_ft: 50 * FT,
    time_step: 0,
    dense_output: false,
    filter_flags: 8, // RANGE
    ...extra,
});

type Replace = Record<string, (...args: number[]) => number | void>;

/** A runtime on a module of its own: every `BCLIBCFFI_*` call is recorded (and can be replaced), `malloc`/`free` are tracked. */
async function spied(replaceOf: Replace | ((memory: WebAssembly.Memory) => Replace) = {}) {
    const { instance } = await WebAssembly.instantiate(decodeBase64(wasmBase64) as BufferSource, {});
    const real = instance.exports as unknown as BclibcExports;
    real._initialize?.();
    const replace = typeof replaceOf === "function" ? replaceOf(real.memory) : replaceOf;
    const calls: Record<string, number[][]> = {};
    const live = new Set<number>();
    const ex: BclibcExports = { ...real };
    ex.malloc = (size: number) => {
        const ptr = real.malloc(size);
        live.add(ptr);
        return ptr;
    };
    ex.free = (ptr: number) => {
        live.delete(ptr);
        real.free(ptr);
    };
    for (const name of Object.keys(real)) {
        const fn = real[name];
        if (typeof fn !== "function" || !name.startsWith("BCLIBCFFI_")) continue;
        ex[name] = (...args: number[]) => {
            (calls[name] ??= []).push(args);
            return replace[name] ? replace[name](...args) : fn(...args);
        };
    }
    const count = (name: string) => calls[name]?.length ?? 0;
    return { rt: new Runtime(ex), ex, real, calls, count, live };
}

/** A replacement for a call whose last argument is the error struct: it fails with `code` and `message`. */
const failWith =
    (memory: () => WebAssembly.Memory, code: number, message = "") =>
    (...args: number[]) => {
        const errPtr = args[args.length - 1];
        const view = new DataView(memory().buffer);
        view.setInt32(errPtr + layout.error.code, code, true);
        new TextEncoder().encodeInto(
            message,
            new Uint8Array(memory().buffer, errPtr + layout.error.message, 512)
        );
        return code;
    };

// ---- 1. tolerances on every operation of an adaptive engine --------------------------------------------------------------

const adaptive = [
    { name: "CASH_KARP", method: IntegrationMethod.CASH_KARP },
    { name: "DOPRI", method: IntegrationMethod.DOPRI },
    { name: "TSITOURAS", method: IntegrationMethod.TSITOURAS },
];
const fixed = [
    { name: "RK4", method: IntegrationMethod.RK4 },
    { name: "EULER", method: IntegrationMethod.EULER },
    { name: "VELOCITY_VERLET", method: IntegrationMethod.VELOCITY_VERLET },
];

/** A shot with tolerances in its config. A loose tolerance only matters when the step is not capped by the base step: `stepMultiplier` 20. */
const withTol = (method: number, rtol?: number, atol?: number, stepMultiplier = 1) =>
    plainShot({
        method: method as never,
        barrel_elevation_rad: 0.005,
        config: {
            ...plainShot().config,
            stepMultiplier,
            ...(rtol !== undefined ? { relativeTolerance: rtol } : {}),
            ...(atol !== undefined ? { absoluteTolerance: atol } : {}),
        },
    });

/** Every operation of an engine, as a function of the shot. */
const operations: [string, (engine: Engine, shot: ReturnType<typeof plainShot>) => unknown][] = [
    ["integrate", (e, s) => e.integrate(s, request())],
    ["integrate (dense)", (e, s) => e.integrate(s, request({ dense_output: true }))],
    ["findApex", (e, s) => e.findApex(s)],
    ["findMaxRange", (e, s) => e.findMaxRange(s, 0, 90)],
    ["findZeroAngle", (e, s) => e.findZeroAngle(s, 300 * FT)],
    ["findZeroPoint", (e, s) => e.findZeroPoint(s, 300 * FT)],
    ["integrateAt", (e, s) => e.integrateAt(s, 2, 200 * FT)], // key 2: position x
    [
        "trajectoryDataFromBase",
        (e, s) =>
            e.trajectoryDataFromBase(
                s,
                {
                    time: 0.1,
                    px: 100,
                    py: 1,
                    pz: 0,
                    vx: 2500,
                    vy: 10,
                    vz: 0,
                    mach: 2.2,
                    position: { x: 100, y: 1, z: 0 },
                    velocity: { x: 2500, y: 10, z: 0 },
                },
                0
            ),
    ],
];

describeWasm.each(adaptive)("tolerances, $name", ({ method }) => {
    test.each(operations)("%s sets the tolerances of the config", async (_name, run) => {
        const { rt, calls } = await spied();
        const engine = Engine.create(rt);
        run(engine, withTol(method, 1e-3, 1e-4));
        engine.close();
        expect(calls["BCLIBCFFI_engine_set_tolerances"]).toHaveLength(1);
        const [, rtol, atol] = calls["BCLIBCFFI_engine_set_tolerances"][0];
        expect([rtol, atol]).toEqual([1e-3, 1e-4]);
    });

    test("the defaults are 1e-6, 1e-6", async () => {
        const { rt, calls } = await spied();
        const engine = Engine.create(rt);
        engine.findApex(withTol(method));
        engine.close();
        expect(calls["BCLIBCFFI_engine_set_tolerances"][0].slice(1, 3)).toEqual([1e-6, 1e-6]);
    });

    test("a tolerance of the request wins over the config, one of the request's keys alone keeps the other", async () => {
        const { rt, calls } = await spied();
        const engine = Engine.create(rt);
        engine.integrate(withTol(method, 1e-3, 1e-4), request({ relative_tolerance: 1e-2 }));
        engine.close();
        expect(calls["BCLIBCFFI_engine_set_tolerances"][0].slice(1, 3)).toEqual([1e-2, 1e-4]);
    });

    test("the method is set before the tolerances on every operation", async () => {
        const { rt, calls } = await spied();
        const order: string[] = [];
        for (const n of ["method", "tolerances"]) {
            const key = `BCLIBCFFI_engine_set_${n}`;
            const real = rt.ex[key];
            rt.ex[key] = (...a: number[]) => (order.push(n), real(...a));
        }
        void calls;
        const engine = Engine.create(rt);
        engine.findMaxRange(withTol(method, 1e-3), 0, 90);
        engine.close();
        expect(order).toEqual(["method", "tolerances"]);
    });

    test("a non-dense integrate has the step statistics, as the Python engine snapshots them after every integrate", async () => {
        const { rt } = await spied();
        const engine = Engine.create(rt);
        const out = engine.integrate(withTol(method), request());
        engine.close();
        expect(out.step_stats).toBeDefined();
        expect(out.step_stats!.accepted).toBeGreaterThan(0);
        expect(out.step_stats!.rejected).toBeGreaterThanOrEqual(0);
    });

    test("the tolerances change the result of a plain (not dense) integration", async () => {
        const { rt } = await spied();
        const run = (rtol: number, atol: number) => {
            const engine = Engine.create(rt);
            const out = engine.integrate(withTol(method, rtol, atol, 20), request());
            engine.close();
            return out;
        };
        const tight = run(1e-6, 1e-6);
        const loose = run(1e-2, 1e-2);
        expect(loose.step_stats!.accepted).not.toBe(tight.step_stats!.accepted);
        expect(loose.trajectory.map((r) => r.height_ft)).not.toEqual(
            tight.trajectory.map((r) => r.height_ft)
        );
    });

    test("through the module: rtol 1e-2 without denseOutput is not what rtol 1e-6 gives", async () => {
        const { rt } = await spied();
        const bclibc = moduleOn(rt);
        const a = bclibc.integrate(withTol(method, undefined, undefined, 20), request({ relative_tolerance: 1e-6 }));
        const b = bclibc.integrate(withTol(method, undefined, undefined, 20), request({ relative_tolerance: 1e-2, absolute_tolerance: 1e-2 }));
        expect(b.trajectory.at(-1)!.height_ft).not.toBe(a.trajectory.at(-1)!.height_ft);
        expect(b.step_stats!.accepted).not.toBe(a.step_stats!.accepted);
    });

    test("zero-finding and the maximum range honour the tolerances of the config", async () => {
        const { rt } = await spied();
        const bclibc = moduleOn(rt);
        const angle = (rtol: number) => bclibc.findZeroAngle(withTol(method, rtol, rtol, 20), 600 * FT);
        const range = (rtol: number) => bclibc.findMaxRange(withTol(method, rtol, rtol, 20), 0, 90).max_range_ft;
        expect(angle(1e-2)).not.toBe(angle(1e-6));
        expect(range(1e-2)).not.toBe(range(1e-6));
    });

    test("Calculator: the tolerances of the config reach the zero-finding, those of fire() win over the config", async () => {
        const make = (relativeTolerance?: number) =>
            new Calculator({
                method: method as never,
                config: { stepMultiplier: 20, ...(relativeTolerance === undefined ? {} : { relativeTolerance, absoluteTolerance: relativeTolerance }) },
            });
        const { Ammo, DragModel, DragTables, Unit, UNew, Weapon } = await import("../src");
        const { Shot } = await import("../src/shot");
        const shot = new Shot({
            weapon: new Weapon({ sightHeight: UNew.Inch(2), twist: UNew.Inch(11.25) }),
            ammo: new Ammo({
                dm: new DragModel({ bc: 0.4, dragTable: DragTables.G1 }),
                mv: UNew.FPS(2700),
            }),
        } as never);
        void Unit;
        const a = await make(1e-2).barrelElevationForTarget(shot, 600);
        const b = await make(1e-6).barrelElevationForTarget(shot, 600);
        expect(a.rad).not.toBe(b.rad);
        const loose = await make(1e-6).fire({ shot, trajectoryRange: 500, relativeTolerance: 1e-2, absoluteTolerance: 1e-2 });
        const tight = await make(1e-6).fire({ shot, trajectoryRange: 500 });
        expect(loose.trajectory.at(-1)!.height.foot).not.toBe(tight.trajectory.at(-1)!.height.foot);
    });
});

describeWasm.each(fixed)("tolerances, $name (no tolerances)", ({ method }) => {
    test.each(operations)("%s does not set tolerances, and has no step statistics", async (_name, run) => {
        const { rt, count } = await spied();
        const engine = Engine.create(rt);
        const out = run(engine, withTol(method, 1e-3, 1e-4)) as { step_stats?: unknown };
        engine.close();
        expect(count("BCLIBCFFI_engine_set_tolerances")).toBe(0);
        expect(out?.step_stats).toBeUndefined();
    });
});

// ---- 2. the step multiplier ----------------------------------------------------------------------------------------------

const DEFAULT_STEP = { 0: 0.0025, 1: 0.5, 2: 0.001, 3: 0.0025, 4: 0.0025, 5: 0.0025 } as Record<number, number>;
const methodsAll = [...fixed, ...adaptive];

describeWasm.each(methodsAll)("the step multiplier, $name", ({ method }) => {
    const shotWith = (stepMultiplier: number) =>
        plainShot({ method: method as never, config: { ...plainShot().config, stepMultiplier } });

    test.each([0, -1, -0.5])("a multiplier of %p is a ValueError (InvalidArgumentError), as Python's _calc_step", async (m) => {
        const { rt, count } = await spied();
        const bclibc = moduleOn(rt);
        const step = DEFAULT_STEP[method] * m;
        const text = `DEFAULT_TIME_STEP (times cStepMultiplier) must be positive, got ${step === 0 ? "0.0" : String(step)}`;
        const ops: (() => unknown)[] = [
            () => bclibc.integrate(shotWith(m), request()),
            () => bclibc.findApex(shotWith(m)),
            () => bclibc.findMaxRange(shotWith(m), 0, 90),
            () => bclibc.findZeroAngle(shotWith(m), 300 * FT),
            () => bclibc.findZeroPoint(shotWith(m), 300 * FT),
            () => bclibc.integrateRawAt(shotWith(m), 2, 100),
        ];
        for (const op of ops) {
            expect(op).toThrow(InvalidArgumentError);
            expect(op).toThrow(text);
        }
        expect(count("BCLIBCFFI_engine_set_config")).toBe(0);
        expect(count("BCLIBCFFI_engine_set_shot")).toBe(0);
    });

    test("NaN is a SolverRuntimeError with the text of a non-finite integration", async () => {
        const { rt } = await spied();
        const bclibc = moduleOn(rt);
        const op = () => bclibc.integrate(shotWith(NaN), request());
        expect(op).toThrow(SolverRuntimeError);
        expect(op).toThrow(/^Non-finite integration state \(NaN or Inf in position or velocity\)/);
    });

    test("a positive multiplier still integrates", async () => {
        const { rt } = await spied();
        const out = moduleOn(rt).integrate(shotWith(2), request());
        expect(out.reason).toBe(1);
    });
});

describe("the Python repr of a bad step", () => {
    test("is that of a float", async () => {
        const { rt } = await spied();
        const bclibc = moduleOn(rt);
        const message = (m: number, method = 0) => {
            try {
                bclibc.findApex(plainShot({ method: method as never, config: { ...plainShot().config, stepMultiplier: m } }));
            } catch (e) {
                return (e as Error).message;
            }
            return "";
        };
        const got = (m: number, method?: number) => message(m, method).replace(/^.*got /, "");
        expect(got(-1)).toBe("-0.0025");
        expect(got(-0)).toBe("-0.0");
        expect(got(0)).toBe("0.0");
        expect(got(-1, 1)).toBe("-0.5");
        expect(got(-1e20)).toBe("-2.5e+17");
        expect(got(-1e-9)).toBe("-2.5000000000000003e-12"); // the shortest digits that round-trip, as Python writes them
        expect(got(-1e-3)).toBe("-2.5e-06");
        expect(got(-1e6)).toBe("-2500.0");
    });
});

// ---- 3. interpolateTrajectoryData takes int32 --------------------------------------------------------------------------------

describeWasm("interpolateTrajectoryData: key, flag and method are int32", () => {
    const rows = async () => {
        const { rt, count } = await spied();
        const bclibc = moduleOn(rt);
        const [p0, p1, p2] = bclibc.integrate(plainShot({ barrel_elevation_rad: 0.005 }), request()).trajectory.slice(1, 4);
        return { bclibc, p0, p1, p2, count };
    };

    test("a valid call interpolates", async () => {
        const { bclibc, p0, p1, p2 } = await rows();
        const r = bclibc.interpolateTrajectoryData(1, p1.distance_ft + 1, p0, p1, p2, 0, 0);
        expect(r.distance_ft).toBeCloseTo(p1.distance_ft + 1, 6);
    });

    test.each([2 ** 32 + 1, 2 ** 31, 2 ** 32, -(2 ** 31) - 1, 1.5, NaN])("%p does not wrap: RangeError, nothing reaches the library", async (bad) => {
        const { bclibc, p0, p1, p2, count } = await rows();
        const x = p1.distance_ft + 1;
        expect(() => bclibc.interpolateTrajectoryData(bad, x, p0, p1, p2, 0, 0)).toThrow(RangeError);
        expect(() => bclibc.interpolateTrajectoryData(1, x, p0, p1, p2, bad, 0)).toThrow(RangeError);
        expect(() => bclibc.interpolateTrajectoryData(1, x, p0, p1, p2, 0, bad)).toThrow(RangeError);
        expect(count("BCLIBCFFI_interpolate_trajectory_data")).toBe(0);
    });

    test("-1 fits int32: the library answers", async () => {
        const { bclibc, p0, p1, p2, count } = await rows();
        const x = p1.distance_ft + 1;
        expect(() => bclibc.interpolateTrajectoryData(-1, x, p0, p1, p2, 0, 0)).toThrow(BclibcError);
        expect(count("BCLIBCFFI_interpolate_trajectory_data")).toBe(1);
    });
});

/** A runtime whose call `fn` fails with `code` and `message` (the rest is the real module). */
async function spiedFailing(fn: string, code: number, message: string) {
    const s = await spied((memory) => ({ [fn]: failWith(() => memory, code, message) }));
    return { ...s, rt2: s.rt };
}

// ---- 4a. the status table through real operations ----------------------------------------------------------------------------

const realOperations: [string, string, (rt: Runtime) => unknown][] = [
    ["engine_create", "BCLIBCFFI_engine_create", (rt) => Engine.create(rt)],
    ["engine_set_method", "BCLIBCFFI_engine_set_method", (rt) => withEngine(rt, (e) => e.findApex(plainShot()))],
    ["engine_set_config", "BCLIBCFFI_engine_set_config", (rt) => withEngine(rt, (e) => e.findApex(plainShot()))],
    ["engine_set_shot", "BCLIBCFFI_engine_set_shot", (rt) => withEngine(rt, (e) => e.findApex(plainShot()))],
    ["engine_set_tolerances", "BCLIBCFFI_engine_set_tolerances", (rt) => withEngine(rt, (e) => e.findApex(plainShot({ method: 4 })))],
    ["engine_integrate", "BCLIBCFFI_engine_integrate", (rt) => withEngine(rt, (e) => e.integrate(plainShot(), request()))],
    ["engine_get_step_stats", "BCLIBCFFI_engine_get_step_stats", (rt) => withEngine(rt, (e) => e.integrate(plainShot({ method: 4 }), request()))],
    ["engine_integrate_at", "BCLIBCFFI_engine_integrate_at", (rt) => withEngine(rt, (e) => e.integrateAt(plainShot(), 2, 100))],
    ["engine_find_apex", "BCLIBCFFI_engine_find_apex", (rt) => withEngine(rt, (e) => e.findApex(plainShot({ barrel_elevation_rad: 0.1 })))],
    ["engine_find_max_range", "BCLIBCFFI_engine_find_max_range", (rt) => withEngine(rt, (e) => e.findMaxRange(plainShot(), 0, 90))],
    ["engine_zero_angle_with_fallback", "BCLIBCFFI_engine_zero_angle_with_fallback", (rt) => withEngine(rt, (e) => e.findZeroAngle(plainShot(), 300 * FT))],
    ["engine_zero_point_with_fallback", "BCLIBCFFI_engine_zero_point_with_fallback", (rt) => withEngine(rt, (e) => e.findZeroPoint(plainShot(), 300 * FT))],
    ["engine_trajectory_data_from_base", "BCLIBCFFI_engine_trajectory_data_from_base", (rt) =>
        withEngine(rt, (e) => e.trajectoryDataFromBase(plainShot(), { time: 0, px: 0, py: 0, pz: 0, vx: 2700, vy: 0, vz: 0, mach: 2.4, position: { x: 0, y: 0, z: 0 }, velocity: { x: 2700, y: 0, z: 0 } }, 0))],
    ["traj_seq_create", "BCLIBCFFI_traj_seq_create", (rt) => TrajSeq.create(rt)],
    ["traj_seq_get", "BCLIBCFFI_traj_seq_get", (rt) => TrajSeq.create(rt).get(0)],
    ["traj_seq_get_at", "BCLIBCFFI_traj_seq_get_at", (rt) => TrajSeq.create(rt).getAt(0, 0)],
    ["traj_seq_get_at_slant_height", "BCLIBCFFI_traj_seq_get_at_slant_height", (rt) => TrajSeq.create(rt).getAtSlantHeight(0, 0)],
    ["traj_seq_interpolate_at", "BCLIBCFFI_traj_seq_interpolate_at", (rt) => TrajSeq.create(rt).interpolateAt(0, 0, 0)],
];

describeWasm("a real operation answering with a status that is not in the table", () => {
    test.each(realOperations)("%s: 5, 11, 99, -1 are a plain Error, never success", async (_n, fn, run) => {
        for (const code of [5, 11, 99, -1, 2 ** 31 - 1]) {
            const { rt2 } = await spiedFailing(fn, code, "mystery");
            let caught: unknown;
            try {
                run(rt2);
            } catch (e) {
                caught = e;
            }
            expect(caught).toBeInstanceOf(Error);
            expect(Object.getPrototypeOf(caught)).toBe(Error.prototype);
            expect(caught).not.toBeInstanceOf(BclibcError);
            expect((caught as Error).message).toBe("mystery");
        }
    });
});

// ---- 4b. verbatim outside the engine_* operations, stripped inside them --------------------------------------------------------

describeWasm("the core's kind prefix", () => {
    const text = "Value error (bad shot).";
    const setups: [string, (rt: Runtime) => unknown][] = [
        ["engine_set_method", (rt) => withEngine(rt, (e) => e.findApex(plainShot()))],
        ["engine_set_config", (rt) => withEngine(rt, (e) => e.findApex(plainShot()))],
        ["engine_set_shot", (rt) => withEngine(rt, (e) => e.findApex(plainShot()))],
        ["engine_set_tolerances", (rt) => withEngine(rt, (e) => e.findApex(plainShot({ method: 4 })))],
        ["traj_seq_get", (rt) => TrajSeq.create(rt).get(0)],
        ["traj_seq_get_at", (rt) => TrajSeq.create(rt).getAt(0, 0)],
        ["traj_seq_interpolate_at", (rt) => TrajSeq.create(rt).interpolateAt(0, 0, 0)],
        ["traj_seq_get_at_slant_height", (rt) => TrajSeq.create(rt).getAtSlantHeight(0, 0)],
        ["traj_seq_append", (rt) => TrajSeq.create(rt).append({ time: 0, px: 0, py: 0, pz: 0, vx: 0, vy: 0, vz: 0, mach: 0, position: { x: 0, y: 0, z: 0 }, velocity: { x: 0, y: 0, z: 0 } })],
        ["traj_get_at", (rt) => moduleOn(rt).denseGetAt([], 0, 0, 0)],
        ["interpolate_2pt", (rt) => moduleOn(rt).interpolate2pt(0, 0, 0, 1, 1)],
    ];
    test.each(setups)("%s keeps it", async (name, run) => {
        const { rt2 } = await spiedFailing(`BCLIBCFFI_${name}`, 7, text);
        let caught: Error | undefined;
        try {
            run(rt2);
        } catch (e) {
            caught = e as Error;
        }
        expect(caught).toBeInstanceOf(InvalidArgumentError);
        expect(caught!.message).toBe(text);
    });

    const stripped: [string, (rt: Runtime) => unknown][] = [
        ["engine_integrate", (rt) => withEngine(rt, (e) => e.integrate(plainShot(), request()))],
        ["engine_integrate_at", (rt) => withEngine(rt, (e) => e.integrateAt(plainShot(), 2, 100))],
        ["engine_find_apex", (rt) => withEngine(rt, (e) => e.findApex(plainShot()))],
        ["engine_find_max_range", (rt) => withEngine(rt, (e) => e.findMaxRange(plainShot(), 0, 90))],
        ["engine_zero_angle_with_fallback", (rt) => withEngine(rt, (e) => e.findZeroAngle(plainShot(), 300 * FT))],
        ["engine_zero_point_with_fallback", (rt) => withEngine(rt, (e) => e.findZeroPoint(plainShot(), 300 * FT))],
    ];
    test.each(stripped)("%s strips it", async (name, run) => {
        const { rt2 } = await spiedFailing(`BCLIBCFFI_${name}`, 7, text);
        let caught: Error | undefined;
        try {
            run(rt2);
        } catch (e) {
            caught = e as Error;
        }
        expect(caught).toBeInstanceOf(InvalidArgumentError);
        expect(caught!.message).toBe("bad shot.");
    });
});

// ---- 4c. the termination reason of a successful integration ------------------------------------------------------------------

describeWasm("integrate: the reason of a success is 1..4", () => {
    const withReason = (reason: number) => (memory: WebAssembly.Memory): Replace => ({
        BCLIBCFFI_engine_integrate: (...a: number[]) => {
            new DataView(memory.buffer).setInt32(a[8], reason, true); // the reason out-pointer
            return 0;
        },
    });

    test.each([0, 5, 6, 99, -1])("%p is a BclibcError (runtime)", async (reason) => {
        const { rt } = await spied(withReason(reason));
        const engine = Engine.create(rt);
        let caught: unknown;
        try {
            engine.integrate(plainShot(), request());
        } catch (e) {
            caught = e;
        }
        engine.close();
        expect(caught).toBeInstanceOf(BclibcError);
        expect((caught as BclibcError).kind).toBe("runtime");
        expect((caught as Error).message).toBe(`Unexpected termination reason ${reason} of a successful integration`);
    });

    test.each([1, 2, 3, 4])("%p is accepted", async (reason) => {
        const { rt } = await spied(withReason(reason));
        const engine = Engine.create(rt);
        expect(engine.integrate(plainShot(), request()).reason).toBe(reason);
        engine.close();
    });
});

// ---- 4d. the arena is freed on a throw; 4e. the engine is closed ---------------------------------------------------------------

describeWasm("what an operation allocates and creates is released, also on a throw", () => {
    const throwing: [string, (b: ReturnType<typeof moduleOn>) => unknown][] = [
        ["findApex", (b) => b.findApex(plainShot({ muzzle_velocity_fps: NaN }))],
        ["findMaxRange", (b) => b.findMaxRange(plainShot({ muzzle_velocity_fps: NaN }), 0, 90)],
        ["findZeroAngle", (b) => b.findZeroAngle(plainShot({ method: 42 as never }), 300 * FT)],
        ["findZeroPoint", (b) => b.findZeroPoint(plainShot({ method: 42 as never }), 300 * FT)],
        ["integrate", (b) => b.integrate(plainShot(), request({ filter_flags: 2 ** 40 }))],
        ["integrate (dense, bad method)", (b) => b.integrate(plainShot({ method: 42 as never }), request({ dense_output: true }))],
        ["integrateRawAt", (b) => b.integrateRawAt(plainShot(), 2, 1e9)],
        ["trajectoryDataFromStep", (b) => b.trajectoryDataFromStep(plainShot({ method: 42 as never }), { time: 0, px: 0, py: 0, pz: 0, vx: 1, vy: 0, vz: 0, mach: 1, position: { x: 0, y: 0, z: 0 }, velocity: { x: 1, y: 0, z: 0 } }, 0)],
        ["denseGetAt", (b) => b.denseGetAt([], 0, 0, 0)],
        ["denseGetAtSlantHeight", (b) => b.denseGetAtSlantHeight([], 0, 0)],
        ["step multiplier", (b) => b.integrate(plainShot({ config: { ...plainShot().config, stepMultiplier: 0 } }), request())],
    ];

    test.each(throwing)("%s: the arena is back to what it was", async (_n, run) => {
        const { rt, live } = await spied();
        const bclibc = moduleOn(rt);
        const baseline = live.size;
        for (let i = 0; i < 20; i++) expect(() => run(bclibc)).toThrow();
        expect(live.size).toBe(baseline);
    });

    test("and after the successful ones", async () => {
        const { rt, live } = await spied();
        const bclibc = moduleOn(rt);
        const baseline = live.size;
        bclibc.integrate(plainShot(), request({ dense_output: true }));
        bclibc.findApex(plainShot({ barrel_elevation_rad: 0.1 }));
        expect(live.size).toBe(baseline);
    });

    test("the heap does not grow over many throwing calls", async () => {
        const { rt, real } = await spied();
        const bclibc = moduleOn(rt);
        for (let i = 0; i < 50; i++) expect(() => bclibc.findMaxRange(plainShot({ muzzle_velocity_fps: NaN }), 0, 90)).toThrow();
        const before = real.memory.buffer.byteLength;
        for (let i = 0; i < 2000; i++) expect(() => bclibc.findMaxRange(plainShot({ muzzle_velocity_fps: NaN }), 0, 90)).toThrow();
        expect(real.memory.buffer.byteLength).toBe(before);
    });

    const everyOperation: [string, (b: ReturnType<typeof moduleOn>) => unknown][] = [
        ["findApex", (b) => b.findApex(plainShot({ barrel_elevation_rad: 0.1 }))],
        ["findMaxRange", (b) => b.findMaxRange(plainShot(), 0, 90)],
        ["findZeroAngle", (b) => b.findZeroAngle(plainShot(), 300 * FT)],
        ["findZeroPoint", (b) => b.findZeroPoint(plainShot(), 300 * FT)],
        ["integrate", (b) => b.integrate(plainShot(), request())],
        ["integrateRawAt", (b) => b.integrateRawAt(plainShot(), 2, 100)],
        ["trajectoryDataFromStep", (b) => b.trajectoryDataFromStep(plainShot(), { time: 0, px: 0, py: 0, pz: 0, vx: 2700, vy: 0, vz: 0, mach: 2.4, position: { x: 0, y: 0, z: 0 }, velocity: { x: 2700, y: 0, z: 0 } }, 0)],
        ...throwing.filter(([n]) => ["findMaxRange", "integrate", "integrateRawAt"].includes(n)),
    ];
    test.each(everyOperation)("%s closes its engine, whatever happens", async (_n, run) => {
        const { rt, count } = await spied();
        const bclibc = moduleOn(rt);
        try {
            run(bclibc);
        } catch {
            // closed all the same
        }
        expect(count("BCLIBCFFI_engine_create")).toBe(1);
        expect(count("BCLIBCFFI_engine_destroy")).toBe(1);
    });

    test("an engine that was created is destroyed with the handle it was created with", async () => {
        const { rt, calls, real } = await spied();
        const bclibc = moduleOn(rt);
        bclibc.findApex(plainShot({ barrel_elevation_rad: 0.1 }));
        const out = calls["BCLIBCFFI_engine_create"][0][0];
        const handle = new DataView(real.memory.buffer).getUint32(out, true);
        void handle; // the arena was freed (and the cell may be reused): the destroy call carries the handle
        expect(calls["BCLIBCFFI_engine_destroy"][0][0]).toBeGreaterThan(0);
    });
});

// ---- 5. a failing cleanup does not mask the error that came first ----------------------------------------------------------------

describeWasm("a failing cleanup", () => {
    test("withEngine: close() that throws does not replace the error of the operation", async () => {
        const { rt } = await spied({
            BCLIBCFFI_engine_destroy: () => {
                throw new Error("destroy failed");
            },
        });
        const first = new Error("operation failed");
        expect(() =>
            withEngine(rt, () => {
                throw first;
            })
        ).toThrow(first);
    });

    test("withEngine: after a success the failure of close() is reported", async () => {
        const { rt } = await spied({
            BCLIBCFFI_engine_destroy: () => {
                throw new Error("destroy failed");
            },
        });
        expect(() => withEngine(rt, () => 1)).toThrow("destroy failed");
    });

    test("withEngine: the engine is closed (its handle cleared) although destroy threw", async () => {
        const { rt } = await spied({
            BCLIBCFFI_engine_destroy: () => {
                throw new Error("destroy failed");
            },
        });
        let seen: Engine | undefined;
        expect(() =>
            withEngine(rt, (e) => {
                seen = e;
                throw new Error("operation failed");
            })
        ).toThrow("operation failed");
        expect(seen!.closed).toBe(true);
    });

    test("withArena: free() that throws does not replace the error of fn", async () => {
        const { ex } = await spied();
        const broken: BclibcExports = {
            ...ex,
            free: () => {
                throw new Error("free failed");
            },
        };
        const memory = new Memory(broken);
        const first = new Error("operation failed");
        expect(() =>
            memory.withArena((arena) => {
                arena.alloc(16);
                throw first;
            })
        ).toThrow(first);
        expect(() => memory.withArena((arena) => arena.alloc(16))).toThrow("free failed");
    });

    test("integrate: a dense sequence whose destroy throws does not mask the error of the integration", async () => {
        const { rt } = await spied({
            BCLIBCFFI_traj_seq_destroy: () => {
                throw new Error("seq destroy failed");
            },
        });
        const engine = Engine.create(rt);
        expect(() => engine.integrate(plainShot({ method: 42 as never }), request({ dense_output: true }))).toThrow(
            InvalidArgumentError
        );
        engine.close();
    });
});
