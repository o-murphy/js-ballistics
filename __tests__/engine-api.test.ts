/**
 * The public engine API of `Calculator` that py_ballisticcalc's `EngineProtocol` has: `findApex`, `findMaxRange`, `zeroAngle`,
 * `zeroPoint`, `findZeroAngle` / `findZeroPoint` (Ridder, `lofted`), `integrateRawAt`. Ported from the Python spec of py_ballisticcalc
 * master (tests/test_zeros.py, tests/test_issues.py, tests/test_computer.py, tests/test_incomplete_shots.py) with the same inputs and
 * expected numbers, on all six integration methods; the tests with no Python counterpart (the lofted zero, the bracket of
 * `findMaxRange`, the shape of the raw point, `zeroAngle` against `zeroPoint`) are the js's own. Python's `raw_value` of a Distance is in
 * inches. The rest of the spec is in the other files of this directory (cant.test.ts, zero-*.test.ts, integrate-raw-at.test.ts, ...).
 */
import { describe, expect, test } from "@jest/globals";
import { WASM_AVAILABLE } from "./wasmAvailable";
import { methods } from "./integrationMethods";
import {
    Ammo,
    Angular,
    Atmo,
    Distance,
    DragModel,
    DragTables,
    InterceptionError,
    IntegrationMethod,
    OutOfRangeError,
    TrajFlag,
    TrajectoryData,
    UNew,
    Unit,
    Velocity,
    Weapon,
    Wind,
} from "../src";
import { Calculator } from "../src/interface";
import { Shot } from "../src/shot";

const inch = (d: Distance) => d.In(Unit.Inch);
const rad = (a: Angular) => a.In(Unit.Radian);

/** `create_slow_shot`: long-range shots take too long to compute at the default step. */
const slowShot = () => new Shot({ weapon: new Weapon(), ammo: new Ammo({ dm: new DragModel({ bc: 0.1, dragTable: DragTables.G1 }), mv: UNew.MPS(50) }) });

/** `create_5_56_mm_shot` (5.56x45mm NATO SS109). */
const shot556 = () =>
    new Shot({
        weapon: new Weapon(),
        ammo: new Ammo({
            dm: new DragModel({ bc: 0.151, dragTable: DragTables.G7, weight: UNew.Grain(62), diameter: UNew.Millimeter(5.56), length: UNew.Millimeter(21.0) }),
            mv: UNew.MPS(900),
        }),
    });

/** `create_23_mm_shot`. */
const shot23 = () =>
    new Shot({
        weapon: new Weapon(),
        ammo: new Ammo({
            dm: new DragModel({ bc: 0.759, dragTable: DragTables.G1, weight: UNew.Gram(108), diameter: UNew.Millimeter(23), length: UNew.Millimeter(108.2) }),
            mv: UNew.MPS(930),
        }),
    });

/** The shots of the "slow" tests: the fixed-step engines at their default step would take too long, 5x the step is enough there. */
const slowConfig = (method: number) =>
    method === IntegrationMethod.RK4 || method === IntegrationMethod.VELOCITY_VERLET
        ? { minimumVelocity: 0, stepMultiplier: 5.0 }
        : { minimumVelocity: 0 };

(WASM_AVAILABLE ? describe : describe.skip).each(methods)("engine API $name", ({ method }) => {
    // region find_max_range / find_apex

    test("findMaxRange on horizontal (test_find_max_range)", async () => {
        const calc = new Calculator({ method, config: slowConfig(method) });
        const [d, a] = await calc.findMaxRange(slowShot());
        expect(d).toBeInstanceOf(Distance);
        expect(a).toBeInstanceOf(Angular);
        expect(Math.abs(inch(d) - inch(UNew.Meter(194.1)))).toBeLessThan(10);
        // a drag-free-ish slow bullet: the angle of the maximum range is a little below 45 degrees
        expect(a.In(Unit.Degree)).toBeGreaterThan(30);
        expect(a.In(Unit.Degree)).toBeLessThan(50);
    });

    test("findMaxRange takes the angle bracket in degrees (default 0..90)", async () => {
        const calc = new Calculator({ method, config: slowConfig(method) });
        const full = await calc.findMaxRange(slowShot());
        const same = await calc.findMaxRange(slowShot(), [0, 90]);
        expect(same[0].In(Unit.Foot)).toBe(full[0].In(Unit.Foot));
        expect(same[1].In(Unit.Radian)).toBe(full[1].In(Unit.Radian));
        // a bracket that does not hold the maximum ends at its upper bound
        const narrow = await calc.findMaxRange(slowShot(), [0, 20]);
        expect(narrow[1].In(Unit.Degree)).toBeGreaterThan(19);
        expect(narrow[1].In(Unit.Degree)).toBeLessThanOrEqual(20.001);
        expect(narrow[0].In(Unit.Foot)).toBeLessThan(full[0].In(Unit.Foot));
    });

    test("findApex has no minimum velocity and the config is kept (test_find_apex_uses_no_min_velocity_and_restores)", async () => {
        const dm = new DragModel({ bc: 0.22, dragTable: DragTables.G7, weight: 168, diameter: 0.308, length: 1.22 });
        const shot = new Shot({ weapon: new Weapon({ sightHeight: 4, twist: 12 }), ammo: new Ammo({ dm, mv: UNew.FPS(2600) }), atmo: Atmo.icao() });
        const mvFps = shot.ammo.mv.In(Velocity.FPS);
        const calc = new Calculator({ method, config: { minimumVelocity: mvFps * 0.99 } });
        shot.relativeAngle = UNew.Degree(5);
        const apex = await calc.findApex(shot);
        expect(apex).toBeInstanceOf(TrajectoryData);
        expect(apex.flag & TrajFlag.APEX).toBeTruthy();
        // the config is as it was: a normal fire still ends at the minimum velocity
        expect(calc.config.minimumVelocity).toBe(mvFps * 0.99);
        const hit = await calc.fire({ shot, trajectoryRange: UNew.Yard(200), trajectoryStep: UNew.Yard(50), raiseRangeError: false });
        expect(hit.error).toBeDefined();
        expect((hit.error as { reason: string }).reason).toBe("Minimum velocity reached");
    });

    test("findApex is the point where the vertical velocity changes sign", async () => {
        const calc = new Calculator({ method });
        const shot = shot556();
        shot.relativeAngle = UNew.Degree(5);
        const apex = await calc.findApex(shot);
        expect(apex.angle.In(Unit.Radian)).toBeCloseTo(0, 1); // velocity vector horizontal (a rate of 1 degree is the sampling)
        expect(Math.abs(apex.angle.In(Unit.Degree))).toBeLessThan(1);
        expect(apex.height.In(Unit.Foot)).toBeGreaterThan(0);
        expect(apex.distance.In(Unit.Foot)).toBeGreaterThan(0);
    });

    test("findApex needs a barrel elevation above 0 (ValueError of Python)", async () => {
        const calc = new Calculator({ method });
        await expect(calc.findApex(shot556())).rejects.toThrow(/barrel elevation/i);
    });

    // endregion

    // region zero finding

    test("zero at max range with findZeroAngle (test_zero_at_max_range)", async () => {
        const distance = UNew.Meter(159.0);
        const shot = slowShot();
        shot.slantAngle = UNew.Degree(15); // max horizontal range 159.4
        const calc = new Calculator({ method, config: slowConfig(method) });
        const zeroAngle = await calc.findZeroAngle(shot, distance);
        shot.barrelElevation = zeroAngle;
        const hit = await calc.fire({ shot, trajectoryRange: distance, filterFlags: TrajFlag.ZERO_DOWN });
        const zeroDown = hit.flag(TrajFlag.ZERO_DOWN);
        expect(zeroDown).toBeDefined();
        expect(Math.abs(inch(zeroDown!.slantHeight))).toBeLessThan(10);
    });

    test("zero with a look angle (test_zero_with_look_angle)", async () => {
        const target = UNew.Meter(1000);
        const shot = shot556();
        shot.lookAngle = UNew.Degree(30);
        const calc = new Calculator({ method });
        await calc.setWeaponZero(shot, target);
        const horizontal = UNew.Meter(target.In(Unit.Meter) * Math.cos(shot.lookAngle.In(Unit.Radian)));
        const hit = await calc.fire({ shot, trajectoryRange: horizontal, filterFlags: TrajFlag.ZERO_DOWN });
        const zeroDown = hit.flag(TrajFlag.ZERO_DOWN);
        expect(zeroDown).toBeDefined();
        expect(Math.abs(inch(zeroDown!.slantDistance) - inch(target))).toBeLessThan(10);
    });

    test("zeroPoint is the terminal point of the zero iteration (test_zero_point_reuses_the_successful_zero_iteration)", async () => {
        const target = UNew.Yard(200);
        const calc = new Calculator({ method });
        const [angle, point] = await calc.zeroPoint(shot556(), target);
        expect(angle).toBeInstanceOf(Angular);
        expect(point.flag).toBe(TrajFlag.RANGE);
        expect(Math.abs(inch(point.slantDistance) - inch(target))).toBeCloseTo(0, 1); // approx abs=1e-2
        expect(Math.abs(inch(point.slantDistance) - inch(target))).toBeLessThan(1e-2);
        expect(Math.abs(inch(point.slantHeight))).toBeLessThan(1e-1);
    });

    test("zeroAngle is the total elevation of zeroPoint, look angle included", async () => {
        const target = UNew.Yard(200);
        const calc = new Calculator({ method });
        const shot = shot556();
        shot.lookAngle = UNew.Degree(5);
        const angle = await calc.zeroAngle(shot, target);
        const [pointAngle] = await calc.zeroPoint(shot, target);
        expect(rad(angle)).toBeCloseTo(rad(pointAngle), 9);
        // barrelElevationForTarget is relative to the look angle
        const relative = await calc.barrelElevationForTarget(shot, target);
        expect(rad(relative)).toBeCloseTo(rad(angle) - shot.lookAngle.In(Unit.Radian), 12);
    });

    test("findZeroPoint matches findZeroAngle on the lower arc (test_find_zero_point_matches_find_zero_angle)", async () => {
        const target = UNew.Yard(200);
        const calc = new Calculator({ method });
        const [angle, point] = await calc.findZeroPoint(shot556(), target, false);
        const expected = await calc.findZeroAngle(shot556(), target, false);
        expect(rad(angle)).toBeCloseTo(rad(expected), 12);
        expect(point.flag).toBe(TrajFlag.RANGE);
        expect(Math.abs(inch(point.slantDistance) - inch(target))).toBeLessThan(1e-2);
        // lofted defaults to false
        const byDefault = await calc.findZeroAngle(shot556(), target);
        expect(rad(byDefault)).toBe(rad(expected));
    });

    test("the lofted zero is the higher arc and hits the same point", async () => {
        const target = UNew.Meter(100);
        const calc = new Calculator({ method, config: slowConfig(method) });
        const shot = shot556();
        const low = await calc.findZeroAngle(shot, target, false);
        const high = await calc.findZeroAngle(shot, target, true);
        expect(rad(high)).toBeGreaterThan(rad(low));
        expect(high.In(Unit.Degree)).toBeLessThan(89.9 + 1e-9);
        const [lowAngle, lowPoint] = await calc.findZeroPoint(shot, target, false);
        const [highAngle, highPoint] = await calc.findZeroPoint(shot, target, true);
        expect(rad(lowAngle)).toBeCloseTo(rad(low), 12);
        expect(rad(highAngle)).toBeCloseTo(rad(high), 12);
        for (const point of [lowPoint, highPoint]) {
            expect(point.flag).toBe(TrajFlag.RANGE);
            expect(Math.abs(inch(point.slantDistance) - inch(target))).toBeLessThan(1e-2);
            expect(Math.abs(inch(point.slantHeight))).toBeLessThan(1e-1);
        }
        // fired at the lofted angle the bullet really crosses the sight line at the target on its way down
        shot.barrelElevation = high;
        const hit = await calc.fire({ shot, trajectoryRange: UNew.Meter(150), filterFlags: TrajFlag.ZERO_DOWN, raiseRangeError: false });
        const down = hit.flag(TrajFlag.ZERO_DOWN);
        expect(down).toBeDefined();
        expect(Math.abs(inch(down!.slantDistance) - inch(target))).toBeLessThan(1);
    });

    test("a lofted zero that cannot be reached is a ZeroFindingError or an OutOfRangeError", async () => {
        const calc = new Calculator({ method });
        await expect(calc.findZeroAngle(shot556(), UNew.Meter(20000), true)).rejects.toThrow(OutOfRangeError);
        await expect(calc.zeroAngle(shot556(), UNew.Meter(20000))).rejects.toThrow(OutOfRangeError);
    });

    test("aim is relative to the weapon zero (test_aim_is_relative_to_weapon_zero)", async () => {
        const target = UNew.Yard(200);
        const zero = UNew.Yard(100);
        const shot = shot556();
        shot.lookAngle = UNew.Degree(5);
        const calc = new Calculator({ method });
        await calc.setWeaponZero(shot, zero);
        const [verticalHold, windage, point] = await calc.aim(shot, target);
        const targetZeroElevation = await calc.barrelElevationForTarget(shot, target);
        const expected = rad(targetZeroElevation) - rad(shot.weapon.zeroElevation);
        expect(rad(verticalHold)).toBeCloseTo(expected, 12);
        expect(rad(windage)).toBe(rad(point.windageAngle));
        expect(Math.abs(inch(point.slantDistance) - inch(target))).toBeLessThan(1e-2);
    });

    test("a vertical shot zeroes at the look angle (test_vertical_shot_zero)", async () => {
        const shot = shot556();
        shot.lookAngle = UNew.Degree(90);
        const calc = new Calculator({ method, config: { minimumVelocity: 0 } });
        const zeroAngle = await calc.setWeaponZero(shot, UNew.Meter(1000));
        expect(Math.abs(rad(zeroAngle))).toBeLessThan(Calculator.APEX_IS_MAX_RANGE_RADIANS);
    });

    test("a zero too close returns the look angle (test_zero_too_close)", async () => {
        const shot = shot23();
        const calc = new Calculator({ method });
        const zeroAngle = await calc.setWeaponZero(shot, UNew.Meter(0));
        expect(rad(zeroAngle)).toBe(rad(shot.lookAngle));
    });

    test("a negative sight height: the zero of a very close target is the straight line from the bore (test_negative_sight_height)", async () => {
        // The bore is 100 mm above the sight line, so it must point down 45 degrees to meet the line at 100 mm
        // (py_ballisticcalc master test_zeros.py expects -45.0, abs 1e-4).
        const dmShot = shot23();
        const shot = new Shot({ weapon: new Weapon({ sightHeight: UNew.Millimeter(-100) }), ammo: dmShot.ammo });
        const calc = new Calculator({ method });
        const zeroAngle = await calc.setWeaponZero(shot, UNew.Millimeter(100));
        expect(Math.abs(zeroAngle.In(Unit.Degree) + 45.0)).toBeLessThan(1e-4);
        // and the mirror: a sight 100 mm BELOW the bore points up, by the same 45 degrees
        const below = new Shot({ weapon: new Weapon({ sightHeight: UNew.Millimeter(100) }), ammo: dmShot.ammo });
        expect(Math.abs((await calc.setWeaponZero(below, UNew.Millimeter(100))).In(Unit.Degree) - 45.0)).toBeLessThan(1e-4);
    });

    // test_issues.py TestIssue204: high-elevation targets
    describe.each([
        [1266.55316094695, 2804.89754166274],
        [1576.72944526049, 2767.49890777391],
        [1654.27351633887, 2786.19822471832],
        [2300.47410865875, 2430.91120277438],
        [3256.85098529216, 1608.14125721997],
        [1525.033398, 1458.546722],
        [25.84802369, 2075.624181],
        [1111.465019, 2617.904372],
        [491.1124502, 3047.988662],
    ])("issue 204 point (%f m, %f m)", (x, y) => {
        const make = () => {
            const dm = new DragModel({ bc: 0.22, dragTable: DragTables.G7, weight: UNew.Gram(10), diameter: UNew.Centimeter(7.62), length: UNew.Centimeter(3.0) });
            const shot = new Shot({ weapon: new Weapon(), ammo: new Ammo({ dm, mv: UNew.MPS(800) }), atmo: Atmo.icao() });
            shot.slantAngle = UNew.Radian(Math.atan2(y, x));
            return { shot, distance: UNew.Meter(Math.hypot(x, y)) };
        };
        const calc = new Calculator({ method, config: { stepMultiplier: 5.0 } });

        test("zeroAngle (Newton, Ridder fallback) succeeds", async () => {
            const { shot, distance } = make();
            // Python only asserts "not None" (no raise); here the result is the weapon's zero elevation: finite, above the line, stored
            const zero = await calc.setWeaponZero(shot, distance);
            expect(zero).toBeInstanceOf(Angular);
            const elevation = zero.In(Unit.Degree);
            expect(Number.isFinite(elevation)).toBe(true);
            expect(elevation).toBeGreaterThan(0);
            expect(elevation).toBeLessThan(90);
            expect(shot.weapon.zeroElevation.In(Unit.Degree)).toBe(elevation);
        });

        test("findZeroAngle (Ridder) converges", async () => {
            const { shot, distance } = make();
            const angle = await calc.findZeroAngle(shot, distance);
            expect(angle).toBeInstanceOf(Angular);
            const elevation = angle.In(Unit.Degree);
            expect(Number.isFinite(elevation)).toBe(true);
            expect(elevation).toBeGreaterThan(shot.slantAngle.In(Unit.Degree));
            expect(elevation).toBeLessThan(90);
        });
    });

    // endregion

    // region integrateRawAt

    const rawShot = () => {
        // a 23 mm G1 shot with a 5 m/s cross wind (the js own: Python master has no test_native_parity.py any more)
        const dm = new DragModel({ bc: 0.759, dragTable: DragTables.G1, weight: UNew.Gram(108), diameter: UNew.Millimeter(23), length: UNew.Millimeter(108.2) });
        return new Shot({
            weapon: new Weapon({ sightHeight: UNew.Centimeter(9) }),
            ammo: new Ammo({ dm, mv: UNew.MPS(930) }),
            winds: [new Wind({ velocity: UNew.MPS(5), directionFrom: UNew.Degree(90) })],
        });
    };

    test("integrateRawAt time 0.5 s: the raw point and the full record agree", async () => {
        const calc = new Calculator({ method });
        const [raw, full] = await calc.integrateRawAt(rawShot(), "time", 0.5);
        expect(raw.time).toBeCloseTo(0.5, 9);
        expect(full.time).toBeCloseTo(0.5, 9);
        expect(raw.position.x).toBeCloseTo(full.distance.In(Unit.Foot), 6);
        expect(raw.position.y).toBeCloseTo(full.height.In(Unit.Foot), 6);
        expect(raw.position.z).toBeCloseTo(full.windage.In(Unit.Foot), 6);
        expect(Math.hypot(raw.velocity.x, raw.velocity.y, raw.velocity.z)).toBeCloseTo(full.velocity.In(Velocity.FPS), 6);
        expect(raw.mach).toBeGreaterThan(0);
        expect(full).toBeInstanceOf(TrajectoryData);
        // the fields of the raw point are the ones of its vectors
        expect(raw.px).toBe(raw.position.x);
        expect(raw.vy).toBe(raw.velocity.y);
    });

    test("integrateRawAt by position.x and the other keys", async () => {
        const calc = new Calculator({ method });
        const [raw, full] = await calc.integrateRawAt(rawShot(), "position.x", 300);
        expect(raw.position.x).toBeCloseTo(300, 6);
        expect(full.distance.In(Unit.Foot)).toBeCloseTo(300, 6);
        const [raw2] = await calc.integrateRawAt(rawShot(), "velocity.x", 2000);
        expect(raw2.velocity.x).toBeCloseTo(2000, 4);
        const [raw3] = await calc.integrateRawAt(rawShot(), "mach", raw2.mach);
        expect(raw3.mach).toBeCloseTo(raw2.mach, 6);
    });

    test("integrateRawAt: a key that is not one is an error that says so (Python: AttributeError)", async () => {
        const calc = new Calculator({ method });
        await expect(calc.integrateRawAt(rawShot(), "height", 1)).rejects.toThrow("Cannot interpolate on 'height'");
    });

    test("integrateRawAt: a value the trajectory never reaches is an InterceptionError with the last point", async () => {
        const calc = new Calculator({ method });
        let caught: unknown;
        try {
            await calc.integrateRawAt(rawShot(), "position.x", 1e9);
        } catch (e) {
            caught = e;
        }
        expect(caught).toBeInstanceOf(InterceptionError);
    });

    // endregion
});
