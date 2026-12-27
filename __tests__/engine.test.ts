/**
 * The engine layer of the wasm wrapper (src/wasm/engine.ts, runtime.ts, and the status table of abi.ts), modelled on
 * py_ballisticcalc_ctypes `tests/test_abi_wrapper.py`: handle lifecycle, the borrowed rows being copied, int32 indices,
 * the status table, the stripping of the core's kind prefix, and the integration methods against the v3 header.
 */

import { describe, test, expect } from "@jest/globals";
import { readFileSync } from "fs";
import { resolve } from "path";
import wasmBase64 from "@wasm/bclibc";
import { WasmManager } from "../src/_wasm";
import {
    BclibcError,
    DomainError,
    InterceptionError,
    InvalidArgumentError,
    OutOfBoundsError,
    OutOfRangeError,
    SolverRuntimeError,
    ZeroFindingError,
} from "../src/exceptions";
import {
    clampIndex,
    decodeBase64,
    errorFromStatus,
    EXPECTED_LAYOUT,
    INT32_MAX,
    parseLayout,
    Status,
    stripCoreDecoration,
    toInt32,
    type BclibcExports,
} from "../src/wasm/abi";
import { destroyEngine, Engine, TrajSeq } from "../src/wasm/engine";
import { Runtime } from "../src/wasm/runtime";
import { describeWasm } from "./wasmAvailable";
import { methods } from "./integrationMethods";
import { plainShot } from "./_rawShot";

const FT = 3.28084;
const request = (extra = {}) => ({
    range_limit_ft: 500 * FT,
    range_step_ft: 50 * FT,
    time_step: 0,
    dense_output: false,
    filter_flags: 8, // RANGE
    ...extra,
});

/** A runtime on a module of its own, whose calls are counted (and can be replaced), as the Python tests' `spy`. */
async function spiedRuntime(replace: Record<string, (...args: number[]) => number | void> = {}) {
    const { instance } = await WebAssembly.instantiate(
        decodeBase64(wasmBase64) as BufferSource,
        {}
    );
    const real = instance.exports as unknown as BclibcExports;
    real._initialize?.();
    const calls: Record<string, number> = {};
    const destroyed: number[] = [];
    const created: number[] = [];
    const ex: BclibcExports = { ...real };
    for (const name of Object.keys(real)) {
        const fn = real[name];
        if (typeof fn !== "function" || !name.startsWith("BCLIBCFFI_")) continue;
        ex[name] = (...args: number[]) => {
            calls[name] = (calls[name] ?? 0) + 1;
            if (name === "BCLIBCFFI_engine_destroy") destroyed.push(args[0]);
            if (replace[name]) return replace[name](...args);
            const result = fn(...args);
            if (name === "BCLIBCFFI_engine_create") {
                created.push(new DataView(real.memory.buffer).getUint32(args[0], true));
            }
            return result;
        };
    }
    return { rt: new Runtime(ex), calls, destroyed, created, real };
}

const fingerprint = (
    rows: {
        time: number;
        distance_ft: number;
        height_ft: number;
        velocity_fps: number;
        windage_ft: number;
    }[]
) => rows.map((r) => [r.time, r.distance_ft, r.height_ft, r.velocity_fps, r.windage_ft]);

// ---- the status table ---------------------------------------------------------------------------------------------------

const layout = parseLayout(EXPECTED_LAYOUT);

function errorOf(
    code: number,
    message: string,
    options: {
        f64?: [number, number, number];
        i32?: number;
        strip?: boolean;
        raw?: number[];
        full?: Record<string, number>;
    } = {}
): Error {
    const buffer = new ArrayBuffer(layout.error.size);
    const view = new DataView(buffer);
    view.setInt32(layout.error.code, code, true);
    new TextEncoder().encodeInto(message, new Uint8Array(buffer, layout.error.message, 512));
    (options.f64 ?? [0, 0, 0]).forEach((x, i) =>
        view.setFloat64(layout.error.f64_0 + i * 8, x, true)
    );
    view.setInt32(layout.error.i32_0, options.i32 ?? 0, true);
    const raw = layout.error.raw_data;
    view.setFloat64(raw + layout.baseTraj.time, options.raw?.[0] ?? 0, true);
    view.setFloat64(raw + layout.baseTraj.px, options.raw?.[1] ?? 0, true);
    view.setFloat64(raw + layout.baseTraj.vx, options.raw?.[2] ?? 0, true);
    view.setFloat64(raw + layout.baseTraj.mach, options.raw?.[3] ?? 0, true);
    for (const [name, value] of Object.entries(options.full ?? {})) {
        view.setFloat64(
            layout.error.full_data + (layout.traj as unknown as Record<string, number>)[name],
            value,
            true
        );
    }
    return errorFromStatus(view, 0, layout, { strip: options.strip });
}

describe("status table", () => {
    test("the status codes are the header's", () => {
        expect([
            Status.OK,
            Status.SOLVER_RUNTIME,
            Status.OUT_OF_RANGE,
            Status.ZERO_FINDING,
            Status.INTERCEPTION,
            Status.DOMAIN,
            Status.INVALID_ARGUMENT,
            Status.OUT_OF_BOUNDS,
            Status.LOGIC,
            Status.RUNTIME,
        ]).toEqual([0, 1, 2, 3, 4, 6, 7, 8, 9, 10]);
        expect(Object.keys(Status)).not.toContain("GENERIC"); // v3 has none: 5 is reserved
    });

    test.each([
        [6, DomainError, "domain"],
        [7, InvalidArgumentError, "invalidArgument"],
        [8, OutOfBoundsError, "outOfBounds"],
        [9, BclibcError, "logic"],
        [10, BclibcError, "runtime"],
    ] as const)("status %i is its class, with the library's text", (code, Class, kind) => {
        for (const strip of [false, true]) {
            const e = errorOf(code, "boom", { strip });
            expect(e).toBeInstanceOf(Class);
            expect(e).toMatchObject({ kind, code, message: "boom" });
        }
    });

    test.each([5, 11, 12, 99, -1, 2 ** 31 - 1])(
        "the reserved and unknown status %i is an error, never success",
        (code) => {
            for (const strip of [false, true]) {
                const e = errorOf(code, "what?", { strip });
                expect(e).toBeInstanceOf(Error);
                expect(e).not.toBeInstanceOf(SolverRuntimeError);
                expect(e.message).toBe("what?");
            }
        }
    );

    test("the solver kinds carry their payloads and build their text as the Python classes do", () => {
        const solver = errorOf(1, "Non-finite integration state");
        expect(solver).toBeInstanceOf(SolverRuntimeError);
        expect(solver.message).toBe("Non-finite integration state");

        const range = errorOf(2, "Out of range", { f64: [900, 450, 0.25] }) as OutOfRangeError;
        expect(range).toBeInstanceOf(OutOfRangeError);
        expect(range.requestedDistance.foot).toBeCloseTo(900, 9);
        expect(range.maxRange!.foot).toBeCloseTo(450, 9);
        expect(range.lookAngle!.rad).toBeCloseTo(0.25, 12);
        expect(range.message.endsWith(". Out of range")).toBe(true);
        expect(range).toMatchObject({
            requestedDistanceFt: 900,
            maxRangeFt: 450,
            lookAngleRad: 0.25,
        });

        const zero = errorOf(3, "Error non-convergent", {
            f64: [0.5, 0.125, 0],
            i32: 7,
        }) as ZeroFindingError;
        expect(zero).toBeInstanceOf(ZeroFindingError);
        expect(zero.reason).toBe("Error non-convergent");
        expect(zero.message.startsWith("Error non-convergent. Vertical error 0.5 feet")).toBe(true);
        expect(zero).toMatchObject({
            zeroFindingError: 0.5,
            iterationsCount: 7,
            lastBarrelElevationRad: 0.125,
        });
        expect(zero.lastBarrelElevation.rad).toBeCloseTo(0.125, 12);
    });

    test("an interception carries the last valid point", async () => {
        await WasmManager.init(); // registers nothing new: trajectory_data.ts did, on import
        const e = errorOf(4, "Interception failed", {
            raw: [0.75, 111, 2000, 1116],
            full: { time: 0.75, distance_ft: 111 },
        });
        expect(e).toBeInstanceOf(InterceptionError);
        const [raw, full] = (e as InterceptionError).lastData as unknown as [
            { time: number; px: number; vx: number; mach: number },
            { time: number; distance: { foot: number } },
        ];
        expect(raw).toMatchObject({ time: 0.75, px: 111, vx: 2000, mach: 1116 });
        expect(full.time).toBe(0.75);
        expect(full.distance.foot).toBeCloseTo(111, 9);
    });

    // the vectors of the header ("Error messages are verbatim")
    test.each([
        ["Value error (X).", "X."],
        ["Runtime error (X)", "X"],
        ["Value error (X). Out of range", "X. Out of range"],
        ["Value error (a) b (c)", "a) b (c"], // the LAST ')' closes
        ["Value error (a (b) c", "a (b c"], // a message cut at 511 bytes lost its ')': the rule is applied as it is
        ["Value error ()", "Value error ()"], // the only ')' is right after the prefix: not strictly after
        ["Value error ().", "Value error ()."],
        ["Runtime error ()x", "Runtime error ()x"],
        ["Value error (no close", "Value error (no close"],
        ["Value error(X)", "Value error(X)"], // not the prefix
        ["value error (X)", "value error (X)"], // case matters
        ["Index out of bounds", "Index out of bounds"],
        ["", ""],
        ["Logic error (X)", "Logic error (X)"], // only the two prefixes of the header
        ["prefix Value error (X)", "prefix Value error (X)"], // only at the start
    ])("stripCoreDecoration(%j) is %j", (message, expected) => {
        expect(stripCoreDecoration(message)).toBe(expected);
    });

    test("an engine operation strips the prefix of every kind; the other calls keep the text", () => {
        const message = "Value error (gravity_constant must be negative).";
        for (const code of [1, 6, 7, 8, 9, 10, 99]) {
            expect(errorOf(code, message, { strip: true }).message).toBe(
                "gravity_constant must be negative."
            );
            expect(errorOf(code, message).message).toBe(message);
        }
        expect(errorOf(4, "Runtime error (X)", { strip: true }).message).toBe("X");
        expect((errorOf(3, "Runtime error (X)", { strip: true }) as ZeroFindingError).reason).toBe(
            "X"
        );
        expect(errorOf(2, "Runtime error (X)", { strip: true }).message.endsWith(". X")).toBe(true);
    });

    test("the status the call returned wins over a struct that says another", () => {
        const buffer = new ArrayBuffer(layout.error.size); // code 0 in the struct
        const e = errorFromStatus(new DataView(buffer), 0, layout, { status: Status.LOGIC });
        expect(e).toBeInstanceOf(BclibcError);
        expect(e).toMatchObject({ kind: "logic" });
    });
});

// ---- indices -------------------------------------------------------------------------------------------------------------

describe("int32 indices and enums", () => {
    test.each([
        [0, 0],
        [7, 7],
        [-7, -7],
        [INT32_MAX, INT32_MAX],
        [-INT32_MAX, -INT32_MAX],
        [INT32_MAX + 1, INT32_MAX],
        [-(INT32_MAX + 1), -INT32_MAX], // INT32_MIN is a value of its own for the library: clamp to -INT32_MAX
        [2 ** 32, INT32_MAX], // 2**32 is 0 modulo 2**32: a wrap-around would read step 0
        [2 ** 32 + 1, INT32_MAX],
        [2 ** 53, INT32_MAX],
        [2 ** 70, INT32_MAX],
        [-(2 ** 40), -INT32_MAX],
        [-(2 ** 70), -INT32_MAX],
        [Infinity, INT32_MAX],
        [-Infinity, -INT32_MAX],
    ])("clampIndex(%p) is %p", (index, expected) => {
        expect(clampIndex(index)).toBe(expected);
    });

    test("an index that is not an integer is a TypeError, as Python's operator.index", () => {
        for (const bad of [1.5, NaN, "1" as unknown as number])
            expect(() => clampIndex(bad)).toThrow(TypeError);
    });

    test("an enum or a count that does not fit int32 is a RangeError, never wrapped", () => {
        expect(toInt32("flag", 2 ** 31 - 1)).toBe(2 ** 31 - 1);
        expect(toInt32("flag", -(2 ** 31))).toBe(-(2 ** 31));
        for (const bad of [2 ** 31, 2 ** 40, -(2 ** 31) - 1, 1.5, NaN])
            expect(() => toInt32("flag", bad)).toThrow(RangeError);
    });
});

// ---- the engine's lifetime ---------------------------------------------------------------------------------------------------

describeWasm("engine lifetime", () => {
    test("close() destroys the handle once and is idempotent; the finalizer does not destroy it again", async () => {
        const { rt, destroyed, created } = await spiedRuntime();
        const engine = Engine.create(rt);
        expect(created).toHaveLength(1);
        expect(engine.closed).toBe(false);
        engine.close();
        engine.close();
        engine.close();
        expect(destroyed).toEqual(created);
        expect(engine.closed).toBe(true);
        // what the registry would run on collection: the handle is already taken
        destroyEngine((engine as unknown as { held: { ex: BclibcExports; handle: number } }).held);
        expect(destroyed).toEqual(created);
    });

    test("the safety net (the finalizer's callback) destroys an engine that was not closed, once", async () => {
        const { rt, destroyed, created } = await spiedRuntime();
        const engine = Engine.create(rt);
        const held = (engine as unknown as { held: { ex: BclibcExports; handle: number } }).held;
        destroyEngine(held);
        destroyEngine(held);
        expect(destroyed).toEqual(created);
        expect(engine.closed).toBe(true); // and a use now is the "closed" error, not a use after free
        expect(() => engine.findZeroAngle(plainShot(), 100)).toThrow("closed");
    });

    test("a collected engine is destroyed once (when the host can collect on demand)", async () => {
        const gc = (globalThis as { gc?: () => void }).gc;
        if (!gc) return; // jest does not run with --expose-gc by default: the callback is tested above
        const { rt, destroyed } = await spiedRuntime();
        (() => Engine.create(rt))();
        for (let i = 0; i < 5 && destroyed.length === 0; i++) {
            gc();
            await new Promise((r) => setTimeout(r, 10));
        }
        expect(destroyed).toHaveLength(1);
    });

    test("an operation after close() is an error that says so, and nothing reaches the library", async () => {
        const { rt, calls } = await spiedRuntime();
        const engine = Engine.create(rt);
        engine.close();
        const shot = plainShot({ barrel_elevation_rad: 0.01 });
        expect(() => engine.integrate(shot, request())).toThrow("engine is closed");
        expect(() => engine.findZeroAngle(shot, 100)).toThrow("engine is closed");
        expect(() => engine.findZeroPoint(shot, 100)).toThrow("engine is closed");
        expect(() => engine.findApex(shot)).toThrow("engine is closed");
        expect(() => engine.findMaxRange(shot, 0, 90)).toThrow("engine is closed");
        expect(() => engine.integrateAt(shot, 0, 0.1)).toThrow("engine is closed");
        expect(() => engine.trajectoryDataFromBase(shot, { time: 0 } as never, 0)).toThrow(
            "engine is closed"
        );
        expect(() => engine.stepStats()).toThrow("engine is closed");
        expect(calls["BCLIBCFFI_engine_integrate"]).toBeUndefined();
        expect(calls["BCLIBCFFI_engine_set_shot"]).toBeUndefined();
    });

    test("a failed engine_create throws and leaves nothing to destroy", async () => {
        const { instance } = await WebAssembly.instantiate(
            decodeBase64(wasmBase64) as BufferSource,
            {}
        );
        const real = instance.exports as unknown as BclibcExports;
        real._initialize?.();
        const destroyed: number[] = [];
        let rt!: Runtime;
        const ex: BclibcExports = {
            ...real,
            BCLIBCFFI_engine_create: (_out: number, err: number) => {
                // the library says RUNTIME with a message, and does not write the handle
                const v = new DataView(real.memory.buffer);
                v.setInt32(err + rt.L.error.code, Status.RUNTIME, true);
                new TextEncoder().encodeInto(
                    "out of memory",
                    new Uint8Array(real.memory.buffer, err + rt.L.error.message, 512)
                );
                return Status.RUNTIME;
            },
            BCLIBCFFI_engine_destroy: (h: number) => void destroyed.push(h),
        };
        rt = new Runtime(ex);
        expect(() => Engine.create(rt)).toThrow(BclibcError);
        expect(() => Engine.create(rt)).toThrow("out of memory");
        expect(destroyed).toEqual([]);
    });

    test("a status that is not OK is thrown whatever it is, the reserved 5 included", async () => {
        for (const code of [5, 11, 99, -3]) {
            const { instance } = await WebAssembly.instantiate(
                decodeBase64(wasmBase64) as BufferSource,
                {}
            );
            const real = instance.exports as unknown as BclibcExports;
            real._initialize?.();
            const rt = new Runtime({ ...real, BCLIBCFFI_engine_create: () => code });
            expect(() => Engine.create(rt)).toThrow(Error);
        }
    });
});

// ---- borrowed rows ------------------------------------------------------------------------------------------------------------

describeWasm.each(methods)("borrowed rows are copied, $name", ({ method }) => {
    test("integrating twice on one engine keeps the first result", async () => {
        const { rt } = await spiedRuntime();
        const engine = Engine.create(rt);
        const first = engine.integrate(
            plainShot({ method, barrel_elevation_rad: 0.004 }),
            request()
        );
        const snapshot = fingerprint(first.trajectory);
        expect(snapshot.length).toBeGreaterThanOrEqual(5);
        const second = engine.integrate(
            plainShot({ method, twist_inch: 8, barrel_elevation_rad: 0.07 }),
            request({ range_limit_ft: 900 * FT, range_step_ft: 25 * FT })
        );
        expect(fingerprint(second.trajectory)).not.toEqual(snapshot);
        expect(fingerprint(first.trajectory)).toEqual(snapshot); // still what it was
        const fresh = Engine.create(rt).integrate(
            plainShot({ method, barrel_elevation_rad: 0.004 }),
            request()
        );
        expect(fingerprint(fresh.trajectory)).toEqual(snapshot); // and what a fresh engine gives
        engine.close();
    });

    test("a dense result outlives the next integrate, and its sequence handle is destroyed", async () => {
        const { rt, calls } = await spiedRuntime();
        const engine = Engine.create(rt);
        const first = engine.integrate(
            plainShot({ method, barrel_elevation_rad: 0.004 }),
            request({ dense_output: true })
        );
        const times = first.dense_trajectory.map((s) => s.time);
        const stats = first.step_stats;
        expect(times.length).toBeGreaterThanOrEqual(3);
        engine.integrate(
            plainShot({ method, twist_inch: 8, barrel_elevation_rad: 0.07 }),
            request({ dense_output: true, range_limit_ft: 900 * FT })
        );
        expect(first.dense_trajectory.map((s) => s.time)).toEqual(times);
        expect(first.step_stats).toEqual(stats);
        expect(calls["BCLIBCFFI_traj_seq_create"]).toBe(2);
        expect(calls["BCLIBCFFI_traj_seq_destroy"]).toBe(2);
        engine.close();
    });

    test("the sequence of a failed integrate is destroyed too", async () => {
        const { rt, calls } = await spiedRuntime();
        const engine = Engine.create(rt);
        const bad = plainShot({ method, config: { ...plainShot().config, gravityConstant: 0 } });
        expect(() => engine.integrate(bad, request({ dense_output: true }))).toThrow(
            InvalidArgumentError
        );
        expect(calls["BCLIBCFFI_traj_seq_create"]).toBe(1);
        expect(calls["BCLIBCFFI_traj_seq_destroy"]).toBe(1);
        // the engine stays usable after an error
        expect(
            engine.integrate(plainShot({ method }), request()).trajectory.length
        ).toBeGreaterThan(1);
        engine.close();
    });
});

// ---- the sequence ------------------------------------------------------------------------------------------------------------

describeWasm("TrajSeq", () => {
    const step = (k: number) => ({
        time: 0.1 * k,
        px: 10 * k,
        py: 0,
        pz: 0,
        vx: 100,
        vy: 0,
        vz: 0,
        mach: 1,
        position: { x: 10 * k, y: 0, z: 0 },
        velocity: { x: 100, y: 0, z: 0 },
    });
    const seqOf = (rt: Runtime, n: number) => {
        const seq = TrajSeq.create(rt);
        for (let k = 0; k < n; k++) seq.append(step(k));
        return seq;
    };

    test("a huge or negative index is out of bounds, never wrapped to a valid one", async () => {
        const { rt } = await spiedRuntime();
        const seq = seqOf(rt, 1);
        for (const idx of [
            2 ** 31,
            2 ** 32,
            2 ** 32 + 1,
            2 ** 40,
            -(2 ** 40),
            2 ** 53,
            2 ** 70,
            -(2 ** 70),
            Infinity,
            -Infinity,
        ]) {
            expect(() => seq.get(idx)).toThrow(OutOfBoundsError);
        }
        expect(seq.get(-1).time).toBe(0);
        expect(seq.get(0).time).toBe(0);
        seq.destroy();
    });

    test("interpolateAt: the library normalises a negative index once; the edges are out of bounds", async () => {
        const { rt } = await spiedRuntime();
        const seq = seqOf(rt, 4);
        const a = seq.interpolateAt(1, 0, 0.15);
        const b = seq.interpolateAt(-3, 0, 0.15);
        expect(b).toEqual(a);
        for (const idx of [0, 3, 2 ** 32 + 1, 2 ** 40, -(2 ** 40), 2 ** 70]) {
            expect(() => seq.interpolateAt(idx, 0, 0.15)).toThrow(OutOfBoundsError);
        }
        seq.destroy();
    });

    test("the messages of a sequence call are verbatim", async () => {
        const { rt } = await spiedRuntime();
        const seq = TrajSeq.create(rt);
        let caught: unknown;
        try {
            seq.get(0);
        } catch (error) {
            caught = error;
        }
        expect(caught).toBeInstanceOf(OutOfBoundsError);
        expect((caught as Error).message).not.toBe("");
        expect((caught as Error).message).not.toMatch(/^(Value|Runtime) error \(/);
        seq.destroy();
    });

    test("toArray copies the steps; destroy is idempotent; a destroyed sequence is an error", async () => {
        const { rt, calls } = await spiedRuntime();
        const seq = seqOf(rt, 5);
        const steps = seq.toArray();
        expect(steps.map((s) => s.px)).toEqual([0, 10, 20, 30, 40]);
        expect(seq.length).toBe(5);
        seq.destroy();
        seq.destroy();
        expect(calls["BCLIBCFFI_traj_seq_destroy"]).toBe(1);
        expect(seq.destroyed).toBe(true);
        expect(() => seq.toArray()).toThrow("destroyed");
        expect(steps).toHaveLength(5); // the copy is its own
    });

    test("getAt and getAtSlantHeight on a sequence agree with the span forms of the module", async () => {
        const bclibc = await WasmManager.init();
        const { rt } = await spiedRuntime();
        const engine = Engine.create(rt);
        const out = engine.integrate(
            plainShot({ barrel_elevation_rad: 0.005 }),
            request({ dense_output: true })
        );
        const seq = TrajSeq.create(rt);
        out.dense_trajectory.forEach((s) => seq.append(s));
        const key = bclibc._BaseTrajDataInterpKey;
        expect(seq.getAt(key.POS_X, 100 * FT)).toEqual(
            bclibc.denseGetAt(out.dense_trajectory, key.POS_X, 100 * FT, 0)
        );
        expect(seq.getAtSlantHeight(0, 0)).toEqual(
            bclibc.denseGetAtSlantHeight(out.dense_trajectory, 0, 0)
        );
        seq.destroy();
        engine.close();
    });
});

// ---- operations and their errors --------------------------------------------------------------------------------------------

describeWasm("engine operations", () => {
    test("the core's prefix of an operation is stripped end to end (find_apex with no elevation)", async () => {
        const bclibc = await WasmManager.init();
        let caught: unknown;
        try {
            bclibc.findApex(plainShot()); // barrel elevation 0
        } catch (error) {
            caught = error;
        }
        expect(caught).toBeInstanceOf(InvalidArgumentError);
        expect((caught as Error).message).toBe(
            "Barrel elevation must be greater than 0 to find apex."
        );
    });

    test("the gravity text of an operation is stripped (the header's message, without its prefix)", async () => {
        const bclibc = await WasmManager.init();
        const shot = plainShot({ config: { ...plainShot().config, gravityConstant: 0 } });
        let caught: unknown;
        try {
            bclibc.findZeroAngle(shot, 100);
        } catch (error) {
            caught = error;
        }
        expect(caught).toBeInstanceOf(InvalidArgumentError);
        expect(
            (caught as Error).message.startsWith("gravity_constant must be negative and finite")
        ).toBe(true);
        expect((caught as Error).message).not.toMatch(/^Value error/);
    });

    test("a set-up error (the drag table) keeps the library's text", async () => {
        const bclibc = await WasmManager.init();
        const one = plainShot({ drag_table: [{ Mach: 1, CD: 0.3 }] });
        expect(() => bclibc.integrate(one, request())).toThrow(
            "BCLIBCFFI_engine_set_shot: the drag table needs at least 2 points (drag_table_size < 2)"
        );
    });

    test("the engine stays usable after any error", async () => {
        const { rt } = await spiedRuntime();
        const engine = Engine.create(rt);
        const before = engine.findZeroAngle(plainShot(), 300);
        for (let i = 0; i < 20; i++) {
            expect(() => engine.findZeroAngle(plainShot(), 60000)).toThrow(OutOfRangeError);
            expect(() => engine.findApex(plainShot())).toThrow(InvalidArgumentError);
        }
        expect(engine.findZeroAngle(plainShot(), 300)).toBe(before);
        engine.close();
    });

    test("an out-of-range zero carries the library's text as the note of the Python-built message", async () => {
        const bclibc = await WasmManager.init();
        let caught: OutOfRangeError | undefined;
        try {
            bclibc.findZeroAngle(plainShot(), 60000);
        } catch (error) {
            caught = error as OutOfRangeError;
        }
        expect(caught).toBeInstanceOf(OutOfRangeError);
        expect(caught!.message).toMatch(
            /^Requested distance .* exceeds maximum possible range [\d.]+ feet/
        );
        expect(caught!.maxRange!.foot).toBeCloseTo(caught!.maxRangeFt, 9);
    });

    test("the zero point of a fast path has no point (the angle is valid)", async () => {
        const bclibc = await WasmManager.init();
        const out = bclibc.findZeroPoint(plainShot(), 0.001);
        expect(out.has_point).toBe(false);
        expect(Number.isFinite(out.angle_rad)).toBe(true);
        const normal = bclibc.findZeroPoint(plainShot(), 300);
        expect(normal.has_point).toBe(true);
        expect(normal.point.distance_ft).toBeGreaterThan(0);
    });

    test("find_apex, max range and integrate_at work on every method", async () => {
        const bclibc = await WasmManager.init();
        for (const { method } of methods) {
            const shot = plainShot({ method, barrel_elevation_rad: 0.05 });
            const apex = bclibc.findApex(shot);
            expect(apex.flag & bclibc._TrajFlag.APEX).toBe(bclibc._TrajFlag.APEX);
            expect(apex.height_ft).toBeGreaterThan(0);
            const range = bclibc.findMaxRange(plainShot({ method }), 0, 90);
            expect(range.max_range_ft).toBeGreaterThan(1000);
            const hit = bclibc.integrateRawAt(shot, bclibc._BaseTrajDataInterpKey.POS_X, 300 * FT);
            expect(hit.raw_data.px).toBeCloseTo(300 * FT, 6);
            expect(hit.full_data.distance_ft).toBeCloseTo(300 * FT, 6);
        }
    });

    test("filter_flags that do not fit int32 are a RangeError, and nothing reaches the library", async () => {
        const { rt, calls } = await spiedRuntime();
        const engine = Engine.create(rt);
        for (const flags of [2 ** 31, 2 ** 40, -(2 ** 31) - 1]) {
            expect(() => engine.integrate(plainShot(), request({ filter_flags: flags }))).toThrow(
                RangeError
            );
        }
        expect(calls["BCLIBCFFI_engine_integrate"]).toBeUndefined();
        expect(
            engine.integrate(plainShot(), request({ filter_flags: 2 ** 31 - 1 })).trajectory.length
        ).toBeGreaterThan(1);
        engine.close();
    });

    test("the shot's calc_step stays NaN: set_shot resolves it with the method and config just set", async () => {
        const { rt } = await spiedRuntime();
        const seen: number[] = [];
        const real = rt.ex.BCLIBCFFI_engine_set_shot;
        rt.ex.BCLIBCFFI_engine_set_shot = (eng: number, shot: number, err: number) => {
            seen.push(
                new DataView(rt.ex.memory.buffer).getFloat64(shot + rt.L.shot.calc_step, true)
            );
            return real(eng, shot, err);
        };
        const engine = Engine.create(rt);
        engine.integrate(plainShot({ method: 1 }), request());
        expect(seen).toHaveLength(1);
        expect(Number.isNaN(seen[0])).toBe(true);
        engine.close();
    });

    test("the method is set before the tolerances (set_method resets them), the config before the shot", async () => {
        const { rt } = await spiedRuntime();
        const order: string[] = [];
        for (const name of ["method", "tolerances", "config", "shot", "integrate"]) {
            const key = `BCLIBCFFI_engine_set_${name}`;
            const fnName = name === "integrate" ? "BCLIBCFFI_engine_integrate" : key;
            const real = rt.ex[fnName];
            rt.ex[fnName] = (...args: number[]) => {
                order.push(name);
                return real(...args);
            };
        }
        const engine = Engine.create(rt);
        engine.integrate(
            plainShot({ method: 4 }),
            request({ dense_output: true, relative_tolerance: 1e-8 })
        );
        expect(order).toEqual(["method", "tolerances", "config", "shot", "integrate"]);
        engine.close();
    });
});

// ---- the integration methods against the header -------------------------------------------------------------------------------

describe("integration methods", () => {
    test("the numbers of the module are those of BCLIBCFFI_IntegrationMethod in the v3 header", async () => {
        const header = readFileSync(
            resolve(process.cwd(), "lib/bclibc/include/bclibc/ffi/bclibc_ffi.h"),
            "utf8"
        );
        const value = (name: string) =>
            Number(new RegExp(`BCLIBCFFI_INTEGRATION_${name}\\s*=\\s*(-?\\d+)`).exec(header)![1]);
        const bclibc = await WasmManager.init();
        expect(bclibc._IntegrationMethod).toEqual({
            RK4: value("RK4"),
            EULER: value("EULER"),
            VELOCITY_VERLET: value("VELOCITY_VERLET"),
            CASH_KARP: value("CASH_KARP"),
            DOPRI: value("DORMAND_PRINCE"),
            TSITOURAS: value("TSITOURAS"),
        });
        expect(value("NONE")).toBe(-1);
    });
});

describeWasm.each(methods)("an engine on the method $name", ({ method }) => {
    test("the engine reports the method it was given, and integrates", async () => {
        const { rt } = await spiedRuntime();
        const engine = Engine.create(rt);
        expect(engine.method).toBe(-1); // none, until set
        const out = engine.integrate(plainShot({ method }), request());
        expect(engine.method).toBe(method);
        expect(out.reason).toBe(1);
        expect(out.trajectory.at(-1)!.distance_ft).toBeCloseTo(500 * FT, 3);
        engine.close();
    });

    test("an unknown method is an InvalidArgumentError (the engine is unchanged)", async () => {
        const { rt } = await spiedRuntime();
        const engine = Engine.create(rt);
        engine.integrate(plainShot({ method }), request());
        expect(() => engine.integrate(plainShot({ method: 42 as never }), request())).toThrow(
            InvalidArgumentError
        );
        expect(engine.method).toBe(method);
        engine.close();
    });
});
