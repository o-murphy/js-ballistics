/**
 * Edge cases of the zero search: tests/test_zero_edge_cases.py, test_zero_config_restore.py and
 * test_zero_target_below_min_altitude.py of py_ballisticcalc master, same inputs and expected numbers, on all six methods.
 *
 * Not ported: `test_newton_failure_restores_config` and `test_error_from_integration_restores_config` (they drive the private
 * `_find_zero_newton` / `_integrate` of the pure-Python engine; Python skips them for the native engines too: "cythonized engines
 * handle the zero-search limits natively"); `test_target_below_minimum_altitude_matches_python_oracle` (compares a native engine with
 * the pure-Python RK4 engine: there is no second implementation in js).
 */
import { describe, expect, test } from "@jest/globals";
import { WASM_AVAILABLE } from "./wasmAvailable";
import { methods } from "./integrationMethods";
import { expectApprox } from "./_approx";
import { Ammo, Angular, DragModel, DragTables, OutOfRangeError, SolverRuntimeError, TrajFlag, UNew, Unit, Weapon, ZeroFindingError } from "../src";
import type { Distance } from "../src";
import { Calculator } from "../src/interface";
import { Shot } from "../src/shot";

// The firing check is geometric, so the tolerance is the solver's own: the measured miss is below 3e-7 ft on every engine
// (Ridder/Newton stop at cZeroFindingAccuracy = 5e-6 ft), so 1e-4 ft holds with a margin of more than two orders.
const HEIGHT_TOLERANCE_FT = 1e-4;
const rad = (a: Angular) => a.In(Unit.Radian);
const ft = (d: Distance) => d.In(Unit.Foot);

function makeShot(cantDeg = 0.0, lookDeg = 0.0): Shot {
    return new Shot({
        weapon: new Weapon({ sightHeight: UNew.Inch(2), twist: UNew.Inch(11) }),
        ammo: new Ammo({ dm: new DragModel({ bc: 0.243, dragTable: DragTables.G7 }), mv: UNew.MPS(800) }),
        lookAngle: UNew.Degree(lookDeg),
        cantAngle: UNew.Degree(cantDeg),
    });
}

/** Fire `shot` with the barrel elevation `elevation` (vertical plane, from horizontal); the miss of the line of sight, in feet. */
async function slantHeightAtTargetFt(calc: Calculator, shot: Shot, elevation: Angular, distance: Distance): Promise<number> {
    shot.weapon.zeroElevation = UNew.Radian(0);
    shot.barrelElevation = elevation; // the pitch in the canted sight plane that fires exactly `elevation`
    const horizontal = UNew.Foot(ft(distance) * Math.cos(rad(shot.lookAngle)));
    const hit = await calc.fire({ shot, trajectoryRange: horizontal, filterFlags: TrajFlag.RANGE, raiseRangeError: false });
    const point = hit.records[hit.records.length - 1];
    expectApprox(ft(point.slantDistance), ft(distance), { abs: 1e-3 });
    return ft(point.slantHeight);
}

(WASM_AVAILABLE ? describe : describe.skip).each(methods)("zero edge cases $name", ({ method }) => {
    const calc = () => new Calculator({ method });
    const functions = {
        zero_angle: (c: Calculator, s: Shot, d: Distance) => c.zeroAngle(s, d),
        find_zero_angle: (c: Calculator, s: Shot, d: Distance) => c.findZeroAngle(s, d),
        find_zero_point: (c: Calculator, s: Shot, d: Distance) => c.findZeroPoint(s, d),
    };

    // region C20: zero distance shorter than 0.01 ft

    describe.each(["zero_angle", "find_zero_angle"] as const)("%s", (fn) => {
        test.each([
            [0.0, 0.0], [0.0, 5.0],
            [0.005, 0.0], [0.005, 5.0],
            [-0.005, 0.0], [-0.005, 5.0],
        ])("below 0.01 ft the look angle is returned: the shot is not aimed (distance %f ft, look %f)", async (distanceFt, lookDeg) => {
            const angle = (await functions[fn](calc(), makeShot(0.0, lookDeg), UNew.Foot(distanceFt))) as Angular;
            expectApprox(rad(angle), (lookDeg * Math.PI) / 180.0, { abs: 1e-12 });
        });
    });

    test("0.005 ft is too close however it is expressed; 0.005 m (0.0164 ft) is a geometric close target, which is aimed", async () => {
        const c = calc();
        expect(rad(await c.zeroAngle(makeShot(), UNew.Inch(0.05)))).toBe(0.0); // 0.0042 ft
        const aimed = await c.zeroAngle(makeShot(), UNew.Meter(0.005));
        expect(aimed.In(Unit.Degree)).toBeGreaterThan(0); // straight line from the bore (2 in below the sight) to the target
    });

    test("no trajectory is evaluated for a zero that close, so find_zero_point raises SolverRuntimeError", async () => {
        await expect(calc().findZeroPoint(makeShot(), UNew.Foot(0.005))).rejects.toThrow(SolverRuntimeError);
    });

    test("set_weapon_zero stores a zero elevation of 0 (relative to the look angle) for a distance below 0.01 ft", async () => {
        const shot = makeShot(0.0, 5.0);
        expect(rad(await calc().setWeaponZero(shot, UNew.Foot(0.005)))).toBe(0.0);
    });

    // endregion

    // region C15: negative distance

    test.each(Object.keys(functions) as (keyof typeof functions)[])(
        "%s: a negative distance is not supported (aim backwards with the look angle): ZeroFindingError",
        async (fn) => {
            await expect(functions[fn](calc(), makeShot(), UNew.Foot(-10))).rejects.toThrow(ZeroFindingError);
        }
    );

    // endregion

    // region C21: cant

    test.each(
        [10.0, 45.0].flatMap((cant) => (["zero_angle", "find_zero_angle"] as const).map((fn) => [fn, cant] as const))
    )("the zero of a canted shot, fired with the same shot, crosses the line of sight at the target (%s, cant %f)", async (fn, cantDeg) => {
        const shot = makeShot(cantDeg);
        const c = calc();
        const distance = UNew.Yard(100);
        const elevation = (await functions[fn](c, shot, distance)) as Angular;
        expectApprox(await slantHeightAtTargetFt(c, shot, elevation, distance), 0.0, { abs: HEIGHT_TOLERANCE_FT });
    });

    test.each([10.0, 45.0])("the sight height is rotated by the cant, so the canted zero needs less elevation than the upright one (cant %f)", async (cantDeg) => {
        const c = calc();
        const distance = UNew.Yard(100);
        const upright = rad(await c.zeroAngle(makeShot(0.0), distance));
        const canted = rad(await c.zeroAngle(makeShot(cantDeg), distance));
        expect(canted).toBeLessThan(upright);
    });

    // endregion

    // region test_zero_config_restore.py

    // A zero search leaves the configuration as the caller set it, whether it succeeds or fails: the limits stay the caller's.
    const LIMITS = { maximumDrop: -5.0, minimumAltitude: -5.0 };
    const slowShot = (mvMps = 100.0) =>
        new Shot({ weapon: new Weapon({ sightHeight: UNew.Meter(0.05) }), ammo: new Ammo({ dm: new DragModel({ bc: 0.31, dragTable: DragTables.G7 }), mv: UNew.MPS(mvMps) }) });

    /** The caller's 5 ft drop limit ends a long shot early (a trajectory that is allowed to fall farther runs on). */
    async function assertLimitsStopShot(c: Calculator) {
        const hit = await c.fire({ shot: slowShot(), trajectoryRange: UNew.Meter(1000), trajectoryStep: UNew.Meter(100), raiseRangeError: false });
        expect(hit.records[hit.records.length - 1].distance.In(Unit.Meter)).toBeLessThan(500.0);
    }

    test("an unreachable target (100 m/s cannot reach 2000 m): the zero search fails, the limits are still the caller's", async () => {
        const c = new Calculator({ method, config: LIMITS });
        const before = structuredClone(c.config);
        const error = await c.zeroAngle(slowShot(), UNew.Meter(2000)).then(() => undefined, (e: unknown) => e);
        expect(error instanceof OutOfRangeError || error instanceof ZeroFindingError).toBe(true);
        expect(c.config).toEqual(before);
        await assertLimitsStopShot(c);
    });

    test("a successful zero leaves the config unchanged", async () => {
        const c = new Calculator({ method, config: LIMITS });
        const before = structuredClone(c.config);
        await c.zeroAngle(slowShot(800.0), UNew.Meter(100));
        expect(c.config).toEqual(before);
        await assertLimitsStopShot(c);
    });

    // endregion

    // region test_zero_target_below_min_altitude.py

    // A zero search must not be cut short by the minimum-altitude limit before the trajectory reaches the target: a steep downward
    // look angle puts the target (50 m below the muzzle, about 164 ft) under minimumAltitude=0. Whatever the limit, the zero is the same angle.
    test("a target below the minimum altitude has the same zero whatever the limit", async () => {
        const zeroRad = async (minimumAltitude: number) => {
            const shot = new Shot({
                weapon: new Weapon({ sightHeight: UNew.Meter(0.1), twist: UNew.Inch(11) }),
                ammo: new Ammo({ dm: new DragModel({ bc: 0.243, dragTable: DragTables.G7 }), mv: UNew.MPS(800.0) }),
                lookAngle: UNew.Degree(-30.0),
            });
            return rad(await new Calculator({ method, config: { minimumAltitude } }).setWeaponZero(shot, UNew.Meter(100.0)));
        };
        expectApprox(await zeroRad(0.0), await zeroRad(-60000.0), { abs: 1e-12 });
    });

    // endregion
});
