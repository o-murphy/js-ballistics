/**
 * Maximum range without a crossing, the order of the range limit and the other limits, and the flight-time bound of a steep downhill
 * search: tests/test_max_range_no_crossing.py, test_range_limit_first.py and test_downhill_flight_bound.py of py_ballisticcalc
 * master, same inputs and expected numbers, on all six integration methods.
 *
 * Not ported: `test_python_and_cython_agree_on_no_crossing` and `..._max_range_only` (compare the pure-Python engine with the Cython
 * one: there is a single implementation in js, bclibc); the RECORDED_M values of test_downhill_flight_bound.py (recorded for the
 * pure-Python and SciPy engines only, none for a native engine: only the bound, finite and non-negative are checked).
 */
import { describe, expect, test } from "@jest/globals";
import { WASM_AVAILABLE } from "./wasmAvailable";
import { methods } from "./integrationMethods";
import { expectApprox } from "./_approx";
import { runWithTimeBound } from "./_timeBound";
import { Ammo, Angular, DragModel, DragTables, OutOfRangeError, RangeError, SolverRuntimeError, TrajFlag, UNew, Unit, Weapon } from "../src";
import { Calculator } from "../src/interface";
import { Shot } from "../src/shot";

const rad = (a: Angular) => a.In(Unit.Radian);

function shotAt(lookAngleDeg = 0.0): Shot {
    return new Shot({
        weapon: new Weapon({ sightHeight: UNew.Meter(0.1), twist: UNew.Inch(11) }),
        ammo: new Ammo({ dm: new DragModel({ bc: 0.243, dragTable: DragTables.G7 }), mv: UNew.MPS(800.0) }),
        lookAngle: UNew.Degree(lookAngleDeg),
    });
}

(WASM_AVAILABLE ? describe : describe.skip).each(methods)("max range limits $name", ({ method }) => {
    // region test_max_range_no_crossing.py

    test.each([
        ["bracket_below_look", [0.0, 10.0]],
        ["degenerate_bracket", [30.0, 30.0]],
    ] as const)("look 30 degrees, no elevation of the bracket rises above the line of sight: 0 ft, not a sentinel (%s)", async (_id, bracket) => {
        const [maxRange] = await new Calculator({ method }).findMaxRange(shotAt(30.0), bracket);
        expect(maxRange.In(Unit.Foot)).toBe(0.0);
    });

    test("a shot that starts below minimumAltitude is cut at once: max range 0 ft; a zero search reports it as 0 ft", async () => {
        const calc = new Calculator({ method, config: { minimumAltitude: 100.0 } });
        const shot = shotAt();
        const [maxRange] = await calc.findMaxRange(shot, [0.0, 90.0]);
        expect(maxRange.In(Unit.Foot)).toBe(0.0);
        for (const search of [() => calc.findZeroAngle(shot, UNew.Meter(300.0)), () => calc.findZeroPoint(shot, UNew.Meter(300.0))]) {
            const error = await search().then(() => undefined, (e: unknown) => e);
            expect(error).toBeInstanceOf(SolverRuntimeError); // the base class of OutOfRangeError
            expect((error as Error).message).not.toContain("9000000000");
            expect(error instanceof OutOfRangeError ? error.maxRange!.In(Unit.Foot) : 0.0).toBe(0.0);
        }
    });

    // endregion

    // region test_range_limit_first.py

    // The range limit is decided before the altitude / drop / velocity limits (the order of the C++ core): a step that crosses the range
    // limit AND a limit in the same step ends the shot at the range limit: no RangeError and no extra row after the row at the range limit.
    const LOOK_DEG = -89.9;
    const TARGET_M = 500.0;
    const BARREL_RAD = -1.569042498149; // barrel elevation of the steep shot the rows were recorded for (a zero of this shot, radians)
    const steepShot = () => {
        const shot = new Shot({
            weapon: new Weapon({ sightHeight: UNew.Meter(0.05) }),
            ammo: new Ammo({
                dm: new DragModel({ bc: 0.31, dragTable: DragTables.G7, weight: UNew.Grain(175), diameter: UNew.Inch(0.308), length: UNew.Inch(1.24) }),
                mv: UNew.MPS(800),
            }),
            lookAngle: UNew.Degree(LOOK_DEG),
        });
        shot.barrelElevation = UNew.Radian(BARREL_RAD);
        return shot;
    };
    const xFt = (TARGET_M / 0.3048) * Math.cos((LOOK_DEG * Math.PI) / 180); // ~2.863 ft: the range limit in x

    // Minimum altitudes (ft) for which the step that crosses the range limit also crosses the altitude limit: the step end of each
    // integrator lies at a different depth, so each integrator is hit by one of them.
    test.each([-1641.0, -1640.5, -1640.44])("the range limit wins over the altitude limit in the same step (minimumAltitude %f ft)", async (minimumAltitude) => {
        const calc = new Calculator({ method, config: { minimumAltitude } });
        const hit = await calc.fire({ shot: steepShot(), trajectoryRange: UNew.Foot(xFt), trajectoryStep: UNew.Foot(xFt), filterFlags: TrajFlag.RANGE, raiseRangeError: false });
        expect(hit.error).toBeUndefined();
        expect(hit.records.map((r) => [r.flag, r.time, r.distance.In(Unit.Foot)])).toHaveLength(2);
        expect(hit.records[0].time).toBe(0.0);
        const last = hit.records[hit.records.length - 1];
        expect(last.flag & TrajFlag.RANGE).toBeTruthy();
        expectApprox(last.distance.In(Unit.Foot), xFt, { abs: 1e-9 });
    });

    test("a shot that hits the altitude limit before it reaches the range limit is unchanged: RangeError, last row = step end", async () => {
        const calc = new Calculator({ method, config: { minimumAltitude: -1641.0 } });
        const hit = await calc.fire({ shot: steepShot(), trajectoryRange: UNew.Foot(10 * xFt), trajectoryStep: UNew.Foot(10 * xFt), filterFlags: TrajFlag.RANGE, raiseRangeError: false });
        expect(hit.error).toBeInstanceOf(RangeError);
        expect(hit.records[hit.records.length - 1].distance.In(Unit.Foot)).toBeLessThan(10 * xFt);
    });

    test("zero_angle of the look -89.9 degree, 500 m shot returns at once (it did not in 600 s) and the shot hits", async () => {
        const calc = new Calculator({ method });
        const shot = steepShot();
        shot.relativeAngle = UNew.Radian(0);
        const angle = await runWithTimeBound(30, () => calc.zeroAngle(shot, UNew.Meter(TARGET_M)));
        shot.relativeAngle = UNew.Radian(rad(angle) - rad(shot.lookAngle));
        const horizontalM = TARGET_M * Math.cos((LOOK_DEG * Math.PI) / 180);
        // (fired with the limits lifted: at the default altitude limit of -1500 ft the shot itself stops short of 500 m below)
        const fireCalc = new Calculator({ method, config: { maximumDrop: -40000.0, minimumAltitude: -40000.0 } });
        const hit = await fireCalc.fire({ shot, trajectoryRange: UNew.Meter(horizontalM), filterFlags: TrajFlag.RANGE, raiseRangeError: false });
        const point = hit.records[hit.records.length - 1];
        expectApprox(point.slantDistance.In(Unit.Meter), TARGET_M, { abs: 1e-3 });
        expect(Math.abs(point.slantHeight.In(Unit.Foot))).toBeLessThan(1e-4);
    });

    // endregion

    // region test_downhill_flight_bound.py

    // The maximum-range search of a downhill shot bounds each probe's flight time (600 s, as in the C++ core): for steep lines of sight
    // the pure-Python engines took minutes (look -45 degrees: 80-90 s, look -89.9 degrees: more than 300 s, against 0.2 s and 2.3 s in
    // the C++ core).
    test.each([-45.0, -89.9])("find_max_range of a steep downhill shot returns in bounded time (look %f)", async (lookAngle) => {
        const calc = new Calculator({ method });
        const [maxRange] = await runWithTimeBound(45, () => calc.findMaxRange(shotAt(lookAngle)));
        expect(Number.isFinite(maxRange.In(Unit.Meter))).toBe(true);
        expect(maxRange.In(Unit.Meter)).toBeGreaterThanOrEqual(0.0);
    });

    // endregion
});
