/**
 * A lofted zero search must not report a jump of the error function as a root: tests/test_false_root.py of py_ballisticcalc master,
 * same inputs and expected numbers, on all six integration methods.
 *
 * The miss at a target is not continuous for a lofted shot near the vertical: a bracket that holds a jump has a sign change that is not a
 * zero, and Ridder's method converges on it all the same. `findZeroAngle` / `findZeroPoint` raise `ZeroFindingError` instead.
 * The reported case: 175 gr G7 .308, 800 m/s, 5 m/s tail wind, 100 m zero, lofted: the search converged on 88.4362 deg, where the error
 * jumps from +8700 ft to -1600 ft, and a shot fired there never reaches 328 ft.
 *
 * Not ported: `test_continuous_root_test_is_scale_free` (the private `_require_continuous_root` helper of the pure-Python engine).
 * The angles recorded for the real lofted zeros (`LEGIT_ANGLES`) exist for the pure-Python engines and SciPy only (Python skips those
 * cases for the native engines); the same zeros are checked here by firing them (height miss within 2e-3 m) on every method, and the
 * RK4, Euler and Verlet recordings are applied to the same-named bclibc methods too (see below).
 */
import { describe, expect, test } from "@jest/globals";
import { WASM_AVAILABLE } from "./wasmAvailable";
import { methods } from "./integrationMethods";
import { expectApprox } from "./_approx";
import { Ammo, Angular, DragModel, DragTables, IntegrationMethod, TrajFlag, UNew, Unit, Weapon, Wind, ZeroFindingError } from "../src";
import { Calculator } from "../src/interface";
import { Shot } from "../src/shot";

const HEIGHT_TOLERANCE_M = 2e-3;
type Winds = readonly (readonly [number, number, number])[];

function makeShot(winds: Winds = [], cantDeg = 0.0): Shot {
    return new Shot({
        weapon: new Weapon({ sightHeight: UNew.Meter(0.05), twist: UNew.Inch(11) }),
        ammo: new Ammo({
            dm: new DragModel({ bc: 0.31, dragTable: DragTables.G7, weight: UNew.Grain(175), diameter: UNew.Inch(0.308), length: UNew.Inch(1.24) }),
            mv: UNew.MPS(800),
        }),
        winds: winds.map(([v, direction, until]) => new Wind({ velocity: UNew.MPS(v), directionFrom: UNew.Degree(direction), untilDistance: UNew.Meter(until) })),
        cantAngle: UNew.Degree(cantDeg),
    });
}

const TAIL_WIND: Winds = [[5.0, 180.0, 3000.0]];
const CROSS_WIND: Winds = [[5.0, 90.0, 3000.0]];

// Lofted zeros that are real roots (the error function is continuous there): name -> (distance m, winds, cant degrees)
const LEGIT_CASES: Record<string, [number, Winds, number]> = {
    d50: [50.0, [], 0.0],
    d100: [100.0, [], 0.0],
    d300: [300.0, [], 0.0],
    d1000: [1000.0, [], 0.0],
    cross300: [300.0, CROSS_WIND, 0.0],
    cant300: [300.0, [], 10.0],
    tail500: [500.0, TAIL_WIND, 0.0],
};

// Elevations (radians) recorded before the discontinuity check for the pure-Python engines (LEGIT_ANGLES of the Python test); the
// native engines have none there. The same algorithms in bclibc agree with them to 5e-10 rad, so the three fixed-step methods are
// held to the recorded angles too (1e-9 rad, as Python holds its pure-Python engines). `cant300` is the elevation of the exact cant model.
const LEGIT_ANGLES: Record<number, Record<string, number>> = {
    [IntegrationMethod.RK4]: {
        d50: 1.5661788498467573,
        d100: 1.5615601782246449,
        d300: 1.5430550710767825,
        d1000: 1.4773083625612102,
        cross300: 1.543053139488336,
        cant300: 1.3939553458072833,
        tail500: 1.5044424365315816,
    },
    [IntegrationMethod.EULER]: { d100: 1.561559495804815, d300: 1.5430532364867933, cant300: 1.3939551100166225 },
    [IntegrationMethod.VELOCITY_VERLET]: { d100: 1.5615606919146785, d300: 1.543056615865713, cant300: 1.3939555943949697 },
};

(WASM_AVAILABLE ? describe : describe.skip).each(methods)("false root of a lofted zero $name", ({ method }) => {
    test.each(["find_zero_angle", "find_zero_point"] as const)(
        "the only sign change of the lofted bracket is the jump: ZeroFindingError, not an angle that misses by 1300 ft (%s)",
        async (fn) => {
            const calc = new Calculator({ method });
            const call = () =>
                fn === "find_zero_angle"
                    ? calc.findZeroAngle(makeShot(TAIL_WIND), UNew.Meter(100), true)
                    : calc.findZeroPoint(makeShot(TAIL_WIND), UNew.Meter(100), true);
            const error = await call().then(() => undefined, (e: unknown) => e);
            expect(error).toBeInstanceOf(ZeroFindingError);
            expect((error as ZeroFindingError).message).toMatch(/No continuous lofted zero/);
            // The error carries the evidence: the elevation the search ended on (near the jump) and its error, thousands of feet.
            expectApprox((error as ZeroFindingError).lastBarrelElevation.In(Unit.Degree), 88.4362, { abs: 0.01 });
            expect((error as ZeroFindingError).zeroFindingError).toBeGreaterThan(1000.0);
        }
    );

    test("the same shot has a low zero: only the lofted search is refused", async () => {
        const angle = await new Calculator({ method }).findZeroAngle(makeShot(TAIL_WIND), UNew.Meter(100));
        expect(angle.In(Unit.Degree)).toBeGreaterThan(0.0);
        expect(angle.In(Unit.Degree)).toBeLessThan(1.0);
    });

    test.each(Object.keys(LEGIT_CASES))("a lofted zero that is a real root still hits the line of sight (%s)", async (name) => {
        const [distanceM, winds, cantDeg] = LEGIT_CASES[name];
        const shot = makeShot(winds, cantDeg);
        const calc = new Calculator({ method });
        const angle = await calc.findZeroAngle(shot, UNew.Meter(distanceM), true);
        const recorded = LEGIT_ANGLES[method]?.[name];
        if (recorded !== undefined) expectApprox(angle.In(Unit.Radian), recorded, { abs: 1e-9 });
        // A lofted flight of a minute: lift the limits that end a shot short (as the zero search does).
        const fireCalc = new Calculator({ method, config: { minimumVelocity: 0.0, maximumDrop: -60000.0, minimumAltitude: -60000.0 } });
        shot.barrelElevation = angle;
        const hit = await fireCalc.fire({ shot, trajectoryRange: UNew.Meter(distanceM * Math.cos(shot.lookAngle.In(Unit.Radian))), filterFlags: TrajFlag.RANGE, raiseRangeError: false });
        const point = hit.records[hit.records.length - 1];
        expectApprox(point.distance.In(Unit.Meter), distanceM, { abs: 1e-3 });
        expectApprox(point.slantHeight.In(Unit.Meter), 0.0, { abs: HEIGHT_TOLERANCE_M });
    });
});
