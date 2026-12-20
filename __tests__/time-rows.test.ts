/**
 * Time rows of the trajectory table: tests/test_time_step_exact.py and tests/test_time_rows_before_range_end.py of
 * py_ballisticcalc master, same inputs and expected numbers, on all six integration methods (the pure-Python RK4 engine they
 * compare with is the RK4 method of the same module here).
 *
 * Not ported: `test_filter_wide_step_emits_time_rows_before_range_row` (drives the Python `TrajectoryDataFilter` class with a
 * synthetic step: the filter is inside bclibc; its behaviour is what the other tests of this file check through real shots);
 * `TINY_SINGLE_TOL` (the float32 tiny_bclibc engine: not a js method).
 */
import { describe, expect, test } from "@jest/globals";
import { WASM_AVAILABLE } from "./wasmAvailable";
import { methods } from "./integrationMethods";
import { expectApprox } from "./_approx";
import { Ammo, DragModel, DragTables, IntegrationMethod, TrajFlag, UNew, Unit, Weapon } from "../src";
import { WasmManager } from "../src/_wasm";
import { Calculator } from "../src/interface";
import { Shot } from "../src/shot";

const TOL = 1e-12; // s; a 32-bit time_step misses it by 1.2e-8 s at the first row after t = 0
const RK4_TOL = 5e-3; // s; engines integrate differently, the time grid itself is exact but a row is a time on that grid
const FT_PER_M = 1 / 0.3048;

const dm175 = () => new DragModel({ bc: 0.31, dragTable: DragTables.G7, weight: UNew.Grain(175), diameter: UNew.Inch(0.308), length: UNew.Inch(1.24) });
const exactShot = () => new Shot({ weapon: new Weapon({ sightHeight: UNew.Meter(0.05) }), ammo: new Ammo({ dm: dm175(), mv: UNew.MPS(800) }) });

/** The rows of a `fire` of `distM` with the steps given (a distance step of 0 means "no range rows" for the module, as for the engine). */
async function rowsOf(method: IntegrationMethod, shot: Shot, distM: number, stepM: number, timeStep: number) {
    const config = new Calculator({ method }).config;
    const out = WasmManager.get().integrate(shot.toWasmShotProps(method, config), {
        range_limit_ft: distM * FT_PER_M,
        range_step_ft: stepM * FT_PER_M,
        time_step: timeStep,
        dense_output: false,
        filter_flags: TrajFlag.RANGE,
    });
    return out.trajectory;
}

(WASM_AVAILABLE ? describe : describe.skip).each(methods)("time rows $name", ({ method }) => {
    test.each([0.3, 0.1, 0.35])("row k of the time schedule has time == k * time_step (time step %f)", async (timeStep) => {
        // (the last row is the range end, not a time row)
        const res = await new Calculator({ method }).fire({
            shot: exactShot(),
            trajectoryRange: UNew.Meter(3000),
            trajectoryStep: UNew.Meter(100000), // no RANGE row but start and end: the rest are time rows
            timeStep,
            filterFlags: TrajFlag.RANGE,
        });
        const rows = res.records.slice(0, -1);
        expect(rows.length).toBeGreaterThanOrEqual(5);
        rows.forEach((row, k) => expectApprox(row.time, k * timeStep, { abs: TOL }, `row ${k}`));
    });

    // region C24: the time schedule runs over the whole trajectory, also past the last range row

    test("range 1500 m, dist_step 5000 m: only the start range row, then the time rows 0, 0.3 ... to the end", async () => {
        await WasmManager.init();
        const rows = await rowsOf(method, exactShot(), 1500, 5000, 0.3);
        const ref = await rowsOf(IntegrationMethod.RK4, exactShot(), 1500, 5000, 0.3);
        expect(rows.length).toBe(ref.length);
        expect(rows.length).toBeGreaterThanOrEqual(12);
        rows.forEach((row, k) => {
            expectApprox(row.time, k * 0.3, { abs: TOL });
            expectApprox(row.time, ref[k].time, { abs: TOL });
        });
    });

    test("dist_step=0 means no range rows (not a division by zero): only the time schedule, as for rk4", async () => {
        await WasmManager.init();
        const rows = await rowsOf(method, exactShot(), 1500, 0, 0.3);
        const ref = await rowsOf(IntegrationMethod.RK4, exactShot(), 1500, 0, 0.3);
        expect(rows.length).toBe(ref.length);
        expect(rows.length).toBeGreaterThanOrEqual(12);
        rows.forEach((row, k) => expectApprox(row.time, k * 0.3, { abs: TOL }));
    });

    test.each([500, 1500, 5000].flatMap((step) => [0.0, 0.3].map((t) => [step, t] as const)))(
        "the row count matches rk4 (dist step %f m, time step %f)",
        async (stepM, timeStep) => {
            await WasmManager.init();
            const rows = await rowsOf(method, exactShot(), 1500, stepM, timeStep);
            const ref = await rowsOf(IntegrationMethod.RK4, exactShot(), 1500, stepM, timeStep);
            expect(rows.length).toBe(ref.length);
            rows.forEach((row, k) => expectApprox(row.time, ref[k].time, { abs: RK4_TOL }));
        }
    );

    // endregion

    // region test_time_rows_before_range_end.py

    // The time rows due before a RANGE row are kept, also when one wide step holds both (matches bclibc `emit_time_rows`): a RANGE row
    // restarts the time schedule from its own time.
    const TIME_STEP = 0.3;
    const RANGE_M = 1500;
    const POS_TOL_M = 0.5; // m; the integrators differ ~0.03 m (Euler ~0.2 m)
    const TIME_TOL = 1e-3; // s
    const endShot = () =>
        new Shot({
            weapon: new Weapon({ sightHeight: UNew.Meter(0.05) }),
            ammo: new Ammo({ dm: new DragModel({ bc: 0.243, dragTable: DragTables.G7, weight: UNew.Grain(175), diameter: UNew.Inch(0.308), length: UNew.Inch(1.24) }), mv: UNew.MPS(800) }),
            relativeAngle: UNew.Degree(0.15),
        });

    test.each([500, 1500])("a time row before the range end is kept (dist step %f m)", async (distStepM) => {
        await WasmManager.init();
        const rows = await rowsOf(method, endShot(), RANGE_M, distStepM, TIME_STEP);
        const ref = await rowsOf(IntegrationMethod.RK4, endShot(), RANGE_M, distStepM, TIME_STEP);
        const times = rows.map((r) => r.time);
        expect({ n: rows.length, times }).toEqual({ n: ref.length, times });

        // every row after the first is a time row (previous row + time_step) or a range row (multiple of dist_step / the end)
        let timeRows = 0;
        for (let i = 1; i < rows.length; i++) {
            const xM = rows[i].distance_ft / FT_PER_M;
            const isRange = (Math.abs(xM / distStepM - Math.round(xM / distStepM)) * distStepM < 1e-3) || Math.abs(xM - RANGE_M) < 1e-3;
            const isTime = Math.abs(rows[i].time - rows[i - 1].time - TIME_STEP) < 1e-9;
            expect({ t: rows[i].time, xM, ok: isRange || isTime }).toEqual({ t: rows[i].time, xM, ok: true });
            if (isTime) timeRows++;
        }
        expect(timeRows).toBeGreaterThanOrEqual(10);

        // the last time row before the end row is present: the row before the end row is a time row
        expect(rows.length).toBeGreaterThanOrEqual(3);
        expectApprox(rows[rows.length - 2].time - rows[rows.length - 3].time, TIME_STEP, { abs: 1e-9, rel: 0 }, `last time row lost: ${times}`);
        expect(rows[rows.length - 2].time).toBeLessThan(rows[rows.length - 1].time);
        expectApprox(rows[rows.length - 1].distance_ft / FT_PER_M, RANGE_M, { abs: 1e-3 });

        rows.forEach((row, k) => {
            expectApprox(row.time, ref[k].time, { abs: TIME_TOL, rel: 0 });
            expectApprox(row.distance_ft / FT_PER_M, ref[k].distance_ft / FT_PER_M, { abs: POS_TOL_M, rel: 0 });
        });
    });

    // endregion
});
