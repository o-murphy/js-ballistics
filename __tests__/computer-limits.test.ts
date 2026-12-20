/**
 * The limits of the trajectory and the aim over a range of targets: the tests of tests/test_computer.py
 * (`test_limit_start`, `test_maximum_drop`, `test_min_altitude_downward_only`) and tests/test_zeros.py
 * (`test_aim_corrections_match_fired_trajectory_at_100m_steps`) that computer.test.ts and engine-api.test.ts did not have, same
 * inputs and expected values, on all six integration methods.
 */
import { describe, expect, test } from "@jest/globals";
import { WASM_AVAILABLE } from "./wasmAvailable";
import { methods } from "./integrationMethods";
import { expectApprox } from "./_approx";
import { Ammo, Atmo, DragModel, DragTables, RangeError, UNew, Unit, Weapon } from "../src";
import { Calculator } from "../src/interface";
import { Shot } from "../src/shot";

const ammo168 = () => new Ammo({ dm: new DragModel({ bc: 0.22, dragTable: DragTables.G7, weight: 168, diameter: 0.308, length: 1.22 }), mv: UNew.FPS(2600) });
const baseDm = () => new DragModel({ bc: 0.243, dragTable: DragTables.G7 });

(WASM_AVAILABLE ? describe : describe.skip).each(methods)("limits and aim $name", ({ method }) => {
    test("a shot that violates the config limits instantly still returns at least the initial state (test_limit_start)", async () => {
        const calc = new Calculator({ method, config: { minimumAltitude: 0 } });
        const shot = new Shot({ ammo: ammo168() });
        shot.relativeAngle = UNew.Radian(-0.1);
        const t = await calc.fire({ shot, trajectoryRange: UNew.Meter(100), raiseRangeError: false });
        expect(t.samples.length).toBeGreaterThanOrEqual(1);
        expect(t.error).toBeInstanceOf(RangeError);
    });

    test("maximum_drop is applied correctly, including the adjustment for the sight height (test_maximum_drop)", async () => {
        // maximumDrop is adjusted downward if the start height is negative; the projectile starts at y = -sight_height
        const sightHeight = UNew.Inch(4); // this needs to be a positive value
        const shot = new Shot({ ammo: new Ammo({ dm: baseDm(), mv: UNew.MPS(800) }), weapon: new Weapon({ sightHeight }) });
        shot.relativeAngle = UNew.Degree(0.05);
        const calc = new Calculator({ method, config: { maximumDrop: 0 } });
        let res = await calc.fire({ shot, trajectoryRange: UNew.Meter(500), raiseRangeError: false });
        expect(res.error).toBeDefined();
        expect((res.error as RangeError).reason).toBe(RangeError.MaximumDropReached);
        expectApprox(res.samples[0].height.In(Unit.Inch), -sightHeight.In(Unit.Inch), { rel: 1e-6 });
        expect(res.samples[res.samples.length - 1].height.In(Unit.Inch)).toBeLessThanOrEqual(-sightHeight.In(Unit.Inch));
        expect(res.samples[res.samples.length - 1].time).toBeGreaterThan(0.0);

        // maximumDrop should not be adjusted for a positive start height
        shot.weapon.sightHeight = UNew.Inch(-3);
        res = await calc.fire({ shot, trajectoryRange: UNew.Meter(500), raiseRangeError: false });
        expect(res.error).toBeDefined();
        expect((res.error as RangeError).reason).toBe(RangeError.MaximumDropReached);
        expectApprox(res.samples[0].height.In(Unit.Inch), -shot.weapon.sightHeight.In(Unit.Inch), { rel: 1e-6 });
        expect(res.samples[res.samples.length - 1].height.In(Unit.Inch)).toBeLessThanOrEqual(0.0 + 1e-9);
        expect(res.samples[res.samples.length - 1].time).toBeGreaterThan(0.0);
    });

    test("minimumAltitude only applies once the velocity is not positive (test_min_altitude_downward_only)", async () => {
        const shot = new Shot({ ammo: new Ammo({ dm: baseDm(), mv: UNew.MPS(800) }) });
        shot.relativeAngle = UNew.Degree(0.02);
        const calc = new Calculator({ method, config: { minimumAltitude: 1_000 } });
        const res = await calc.fire({ shot, trajectoryRange: UNew.Meter(500), raiseRangeError: false });
        expect(res.error).toBeDefined();
        expect((res.error as RangeError).reason).toBe(RangeError.MinimumAltitudeReached);
        expect(res.samples[res.samples.length - 1].angle.In(Unit.Radian)).toBeLessThanOrEqual(0.0 + 1e-9);
        expect(res.samples[res.samples.length - 1].time).toBeGreaterThan(0.0);
    });

    test("the aim corrections of the ukrop .338 LM match the fired trajectory at 100 m steps from 100 m through 3 km", async () => {
        // Vertical hold is applied to a copy of the shot and the resulting impact must be on the sight line; windage is compared to the
        // predicted horizontal displacement because Shot has no independent horizontal-hold input.
        const weapon = new Weapon({ sightHeight: UNew.Centimeter(9), twist: 10 });
        const dragModel = new DragModel({ bc: 0.381, dragTable: DragTables.G7, weight: 300, diameter: 0.338, length: UNew.Inch(1.7) });
        const ammo = new Ammo({ dm: dragModel, mv: UNew.MPS(815), powderTemp: UNew.Celsius(0), tempModifier: 0.0123, usePowderSensitivity: true });
        const zero = new Shot({ weapon, ammo, atmo: new Atmo({ altitude: UNew.Meter(150), pressure: UNew.MmHg(745), temperature: UNew.Celsius(-1), humidity: 78 }) });
        const atmo = new Atmo({ altitude: UNew.Meter(150), pressure: UNew.hPa(992), temperature: UNew.Celsius(23), humidity: 29 });
        const shot = new Shot({ weapon, ammo, atmo });
        const calc = new Calculator({ method });
        await calc.setWeaponZero(zero, UNew.Meter(100));

        for (let targetMeters = 100; targetMeters <= 3000; targetMeters += 100) {
            const target = UNew.Meter(targetMeters);
            const [verticalHold, windage, point] = await calc.aim(shot, target);
            const corrected = new Shot({ weapon, ammo, atmo, relativeAngle: verticalHold });
            const hit = await calc.fire({ shot: corrected, trajectoryRange: target });
            const impact = hit.records[hit.records.length - 1];
            expectApprox(point.slantHeight.In(Unit.Inch), 0.0, { abs: 1e-1 }, `${targetMeters} m`);
            expectApprox(impact.slantHeight.In(Unit.Inch), 0.0, { abs: 1e-1 }, `${targetMeters} m`);
            expectApprox(impact.windageAngle.In(Unit.Radian), windage.In(Unit.Radian), { abs: 1e-5 }, `${targetMeters} m`);
        }
    });
});
