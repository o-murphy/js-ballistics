/**
 * The exact cant model of `Shot` and the solvers that work in it: tests/test_cant_zero.py and tests/test_cant_exact.py of
 * py_ballisticcalc master, same inputs and expected numbers, on all six integration methods where the Python tests take an engine.
 *
 * Not ported: `test_props_set_aim_clamps_unreachable_elevation` and the `props.set_aim` half of `test_no_cant_reduces_exactly`
 * (`ShotProps.set_aim` is a Python class; the clamp is inside bclibc's engine, which the zero tests below go through).
 */
import { describe, expect, test } from "@jest/globals";
import { WASM_AVAILABLE } from "./wasmAvailable";
import { methods } from "./integrationMethods";
import { expectApprox } from "./_approx";
import { Ammo, Angular, DragModel, DragTables, InvalidArgumentError, TrajFlag, UNew, Unit, Weapon } from "../src";
import type { Distance } from "../src";
import { Calculator } from "../src/interface";
import { Shot } from "../src/shot";

const CANTS = [0.0, 10.0, 45.0];
const LOOKS = [0.0, 5.0];
const HEIGHT_TOLERANCE_FT = 1e-4;
const rad = (a: Angular) => a.In(Unit.Radian);
const deg = (a: Angular) => a.In(Unit.Degree);
const ft = (d: Distance) => d.In(Unit.Foot);

/** `_make_shot` of test_cant_zero.py */
function zeroShot(cantDeg: number, lookDeg: number, zeroElevation?: Angular): Shot {
    return new Shot({
        weapon: new Weapon({ sightHeight: UNew.Inch(2), twist: UNew.Inch(11), zeroElevation }),
        ammo: new Ammo({ dm: new DragModel({ bc: 0.243, dragTable: DragTables.G7 }), mv: UNew.MPS(800) }),
        lookAngle: UNew.Degree(lookDeg),
        cantAngle: UNew.Degree(cantDeg),
    });
}

/** `_make_shot` of test_cant_exact.py */
function exactShot(cantDeg: number, lookDeg = 0.0, sightHeight?: Distance, mvMps = 800.0): Shot {
    return new Shot({
        weapon: new Weapon({ sightHeight: sightHeight ?? UNew.Inch(2), twist: UNew.Inch(11) }),
        ammo: new Ammo({ dm: new DragModel({ bc: 0.243, dragTable: DragTables.G7 }), mv: UNew.MPS(mvMps) }),
        lookAngle: UNew.Degree(lookDeg),
        cantAngle: UNew.Degree(cantDeg),
    });
}

/** Independent computation: the unit vector of the barrel, by rotating vectors (x forward, y up, z right). */
function directionInWorld(look: number, cant: number, pitch: number): [number, number, number] {
    let x = Math.cos(pitch);
    let y = Math.sin(pitch);
    let z = 0.0;
    [y, z] = [y * Math.cos(cant) - z * Math.sin(cant), y * Math.sin(cant) + z * Math.cos(cant)];
    return [x * Math.cos(look) - y * Math.sin(look), x * Math.sin(look) + y * Math.cos(look), z];
}

const product = <A, B>(a: readonly A[], b: readonly B[]): [A, B][] => a.flatMap((x) => b.map((y) => [x, y] as [A, B]));

// region the Shot (no engine)

describe("the exact cant model of Shot", () => {
    test.each(product(product(CANTS, LOOKS), [0.0, 1.5]).map(([[c, l], z]) => [c, l, z]))(
        "barrel_elevation setter is the inverse of the getter (cant %f, look %f, zero %f mil)",
        (cantDeg, lookDeg, zeroMil) => {
            const shot = zeroShot(cantDeg, lookDeg, UNew.MIL(zeroMil));
            for (const value of [UNew.Degree(0.7), UNew.Degree(-0.3), UNew.Degree(lookDeg + 1.1)]) {
                shot.barrelElevation = value;
                expectApprox(rad(shot.barrelElevation), rad(value), { abs: 1e-12 });
            }
        }
    );

    test("the barrel_elevation setter rejects a cant of 90 degrees (not reachable)", () => {
        const shot = zeroShot(90.0, 0.0);
        expect(() => {
            shot.barrelElevation = UNew.Degree(1);
        }).toThrow(/cant/);
        expect(() => {
            shot.barrelElevation = UNew.Degree(1);
        }).toThrow(InvalidArgumentError);
    });

    test.each(product(product([0.0, 10.0, 45.0, -30.0, 80.0], [0.0, 5.0, -12.0]), [0.3, 1.5, -0.4, 20.0]).map(([[c, l], p]) => [c, l, p]))(
        "the barrel direction matches the closed form (cant %f, look %f, pitch %f)",
        (cantDeg, lookDeg, pitchDeg) => {
            const shot = exactShot(cantDeg, lookDeg);
            shot.relativeAngle = UNew.Degree(pitchDeg);
            const [x, y, z] = directionInWorld((lookDeg * Math.PI) / 180, (cantDeg * Math.PI) / 180, (pitchDeg * Math.PI) / 180);
            expectApprox(rad(shot.barrelElevation), Math.atan2(y, Math.hypot(x, z)), { abs: 1e-14 });
            expectApprox(rad(shot.barrelAzimuth), Math.atan2(z, x), { abs: 1e-14 });
        }
    );

    test.each([0.0, 5.0, -5.0])("with no cant the elevation is look + pitch and the azimuth 0, bit for bit (look %f)", (lookDeg) => {
        const shot = exactShot(0.0, lookDeg);
        shot.weapon.zeroElevation = UNew.MIL(1.7);
        shot.relativeAngle = UNew.Degree(-0.37);
        const look = rad(shot.lookAngle);
        const pitch = rad(shot.weapon.zeroElevation) + rad(shot.relativeAngle);
        expect(rad(shot.barrelElevation)).toBe(look + pitch);
        expect(rad(shot.barrelAzimuth)).toBe(0.0);
        // what the module is given
        const props = shot.toWasmShotProps(0, { stepMultiplier: 1, zeroFindingAccuracy: 5e-6, minimumVelocity: 50, maximumDrop: -15000, maxIterations: 60, gravityConstant: -32.17405, minimumAltitude: -1500 });
        expect(props.barrel_elevation_rad).toBe(look + pitch);
        expect(props.barrel_azimuth_rad).toBe(0.0);
    });

    test.each(product(product(CANTS, LOOKS), [0.0, 1.5]).map(([[c, l], z]) => [c, l, z]))(
        "setter/getter round trip (cant %f, look %f, zero %f mil)",
        (cantDeg, lookDeg, zeroMil) => {
            const shot = exactShot(cantDeg, lookDeg);
            shot.weapon.zeroElevation = UNew.MIL(zeroMil);
            for (const elevationDeg of [lookDeg + 1.1, lookDeg - 0.8, 0.7, 12.0]) {
                shot.barrelElevation = UNew.Degree(elevationDeg);
                expectApprox(deg(shot.barrelElevation), elevationDeg, { abs: 1e-12 * 57.3 });
            }
        }
    );

    test.each(product([10.0, 45.0, 60.0], LOOKS))("an unreachable elevation raises (cant %f, look %f)", (cantDeg, lookDeg) => {
        // The elevation of a canted barrel is limited to asin(R), R = hypot(sin L, cos L cos c).
        const look = (lookDeg * Math.PI) / 180;
        const cant = (cantDeg * Math.PI) / 180;
        const limit = Math.asin(Math.hypot(Math.sin(look), Math.cos(look) * Math.cos(cant)));
        const shot = exactShot(cantDeg, lookDeg);
        shot.barrelElevation = UNew.Radian(limit * 0.999); // reachable
        expect(() => {
            shot.barrelElevation = UNew.Radian(limit * 1.001);
        }).toThrow(/not reachable/);
        expect(() => {
            shot.barrelElevation = UNew.Degree(89.0);
        }).toThrow(/not reachable/);
    });

    test("an unreachable elevation does not change the shot", () => {
        const shot = exactShot(45.0);
        shot.relativeAngle = UNew.Degree(0.5);
        expect(() => {
            shot.barrelElevation = UNew.Degree(60);
        }).toThrow(InvalidArgumentError);
        expectApprox(deg(shot.relativeAngle), 0.5, { abs: 1e-12 });
    });

    test.each([10.0, 45.0])("a small cant differs from the scaled pitch by less than 1e-4 degrees (cant %f)", (cantDeg) => {
        // Magnitude of the change from the former `look + cos(cant) * r`: tiny for an ordinary shot (r about 0.1 deg).
        const shot = exactShot(cantDeg);
        shot.relativeAngle = UNew.Degree(0.1);
        const old = Math.cos((cantDeg * Math.PI) / 180) * ((0.1 * Math.PI) / 180);
        expect(Math.abs(rad(shot.barrelElevation) - old)).toBeLessThan((1e-4 * Math.PI) / 180);
    });
});

// endregion

(WASM_AVAILABLE ? describe : describe.skip).each(methods)("cant of the shot in the solvers $name", ({ method }) => {
    // region test_cant_zero.py

    test.each(product(CANTS, LOOKS))("set_weapon_zero fires the solved elevation (cant %f, look %f)", async (cantDeg, lookDeg) => {
        const calc = new Calculator({ method });
        const shot = zeroShot(cantDeg, lookDeg);
        const distance = UNew.Yard(100);
        // `barrelElevationForTarget` is relative to the look angle.
        const expected = rad(await calc.barrelElevationForTarget(shot, distance)) + rad(shot.lookAngle);
        await calc.setWeaponZero(shot, distance);
        expectApprox(rad(shot.barrelElevation), expected, { abs: 1e-12 });
        // and the trajectory fired with the shot as is crosses the line of sight at the zero distance
        const horizontal = UNew.Foot(ft(distance) * Math.cos((lookDeg * Math.PI) / 180));
        const hit = await calc.fire({ shot, trajectoryRange: horizontal, filterFlags: TrajFlag.RANGE, raiseRangeError: false });
        const point = hit.records[hit.records.length - 1];
        expectApprox(ft(point.slantDistance), ft(distance), { abs: 1e-3 });
        expectApprox(ft(point.slantHeight), 0.0, { abs: HEIGHT_TOLERANCE_FT });
    });

    test.each([10.0, 45.0])("the hold of aim hits the target (cant %f)", async (cantDeg) => {
        // The hold of `aim` is the `relative_angle` that fires the solved elevation.
        const calc = new Calculator({ method });
        const shot = zeroShot(cantDeg, 5.0);
        await calc.setWeaponZero(shot, UNew.Yard(100));
        const target = UNew.Yard(300);
        const expected = rad(await calc.barrelElevationForTarget(shot, target)) + rad(shot.lookAngle);
        const [hold] = await calc.aim(shot, target);
        shot.relativeAngle = hold;
        expectApprox(rad(shot.barrelElevation), expected, { abs: 1e-7 }); // solver tolerance
    });

    test("set_weapon_zero rejects a cant of 90 degrees (before solving)", async () => {
        const calc = new Calculator({ method });
        const shot = zeroShot(90.0, 0.0);
        await expect(calc.setWeaponZero(shot, UNew.Yard(100))).rejects.toThrow(/cant/);
        await expect(calc.setWeaponZero(shot, UNew.Yard(100))).rejects.toThrow(InvalidArgumentError);
        await expect(calc.aim(shot, UNew.Yard(100))).rejects.toThrow(/cant/);
    });

    test("with no cant the stored zero is the solver's angle relative to the look angle, bit for bit", async () => {
        const calc = new Calculator({ method });
        const shot = zeroShot(0.0, 5.0);
        const distance = UNew.Yard(100);
        const relative = await calc.barrelElevationForTarget(shot, distance);
        const stored = await calc.setWeaponZero(shot, distance);
        expect(rad(stored)).toBe(rad(relative));
    });

    // endregion

    // region test_cant_exact.py: the solvers

    /** Height above the line of sight and windage (feet) at the slant `distance`. */
    async function fireMissFt(calc: Calculator, shot: Shot, distance: Distance): Promise<[number, number]> {
        const horizontal = UNew.Foot(ft(distance) * Math.cos(rad(shot.lookAngle)));
        const hit = await calc.fire({ shot, trajectoryRange: horizontal, filterFlags: TrajFlag.RANGE, raiseRangeError: false });
        const point = hit.records[hit.records.length - 1];
        return [ft(point.slantHeight), ft(point.windage)];
    }

    test.each(LOOKS)("a lofted zero with a cant hits the line of sight in height (look %f)", async (lookDeg) => {
        // (Python runs this on RK4 and SciPy only: slow in pure Python. The native engines are fast, so all six run it here.)
        const shot = exactShot(10.0, lookDeg, UNew.Meter(0.05));
        const calc = new Calculator({ method, config: { minimumVelocity: 0.0, maximumDrop: -60000.0, minimumAltitude: -60000.0 } });
        const distance = UNew.Meter(300);
        shot.barrelElevation = await calc.findZeroAngle(shot, distance, true);
        const [missFt, windageFt] = await fireMissFt(calc, shot, distance);
        expectApprox(missFt * 0.3048, 0.0, { abs: 1e-3 });
        expect(Math.abs(windageFt)).toBeGreaterThan(1.0); // the canted lofted shot lands well to the side; nothing constrains it
    });

    test.each(
        product(product([10.0, 60.0], [[0.05, 0.0], [0.5, 0.0], [0.5, 10.0]] as const), [0.05, 0.1, 0.2]).map(([[c, [s, l]], d]) => [c, s, l, d] as const)
    )("the close-target zero with a cant (cant %f, sight %f m, look %f, distance %f m)", async (cantDeg, sightM, lookDeg, distanceM) => {
        // The very close shot shortcut follows the exact model: the bore is offset sideways by `h sin(cant)`.
        const h = sightM;
        const d = distanceM;
        const look = (lookDeg * Math.PI) / 180;
        const cant = (cantDeg * Math.PI) / 180;
        const shortcut = d < 2.0 * h * Math.cos(cant);
        const steepCantCase = [[0.05, 0.0, 60.0, 0.1], [0.05, 0.0, 60.0, 0.2]].some(([a, b, c, e]) => a === sightM && b === lookDeg && c === cantDeg && e === distanceM);
        const shot = exactShot(cantDeg, lookDeg, UNew.Meter(sightM));
        const calc = new Calculator({ method });
        const elevation = await calc.findZeroAngle(shot, UNew.Meter(distanceM));
        const pitch = Math.atan2(h * Math.cos(look), d + h * Math.cos(cant) * Math.sin(look));
        if (shortcut) {
            const [x, y, z] = directionInWorld(look, cant, pitch);
            expectApprox(rad(elevation), Math.atan2(y, Math.hypot(x, z)), { abs: 1e-12 });
        }
        // The pitch is reachable as a barrel elevation only up to pi/2 - phi, phi = atan2(sin L, cos L cos c). A very high
        // sight on a steep cant needs more (the elevation has no pitch to aim back): the call has answered, nothing can hit.
        const answered = Number.isFinite(rad(elevation));
        expect(answered).toBe(true);
        if (pitch > Math.PI / 2 - Math.atan2(Math.sin(look), Math.cos(look) * Math.cos(cant)) + 1e-9) return;
        shot.barrelElevation = elevation;
        const [missFt] = await fireMissFt(calc, shot, UNew.Meter(distanceM));
        if (steepCantCase) {
            // C38: the zero is searched in the reachable elevations only (<= 30 deg), 12.92 deg at 0.1 m and 6.97 deg at 0.2 m
            expectApprox(deg(elevation), distanceM === 0.1 ? 12.921 : 6.9654, { abs: 2e-3 });
        }
        expectApprox(missFt * 0.3048, 0.0, { abs: steepCantCase ? 1e-3 : 2e-3 });
    });

    /** Largest range over a grid of reachable elevations (each evaluated on its own, as a one-point bracket), refined once. */
    async function bruteForceMaxRangeFt(calc: Calculator, shot: Shot, limitDeg: number): Promise<number> {
        const rangeAt = async (d: number) => ft((await calc.findMaxRange(shot, [d, d + 1e-9]))[0]);
        const step = limitDeg / 12;
        let best: [number, number] = [-Infinity, 0];
        for (let k = 0; k <= 12; k++) {
            const r = await rangeAt(k * step);
            if (r > best[0] || (r === best[0] && k * step > best[1])) best = [r, k * step];
        }
        const fineLo = Math.max(0.0, best[1] - step);
        const fineHi = Math.min(limitDeg, best[1] + step);
        let fineBest = -Infinity;
        for (let k = 0; k <= 16; k++) fineBest = Math.max(fineBest, await rangeAt(fineLo + (k * (fineHi - fineLo)) / 16));
        return Math.max(fineBest, best[0]);
    }

    test.each(product([0.0, 45.0, 60.0, 75.0, 80.0], [0.0, 8.0]))(
        "the max range search brackets the reachable elevations (cant %f, look %f)",
        async (cantDeg, lookDeg) => {
            // C38: with a cant, `findMaxRange` searches elevations up to asin(R) only and finds the true maximum.
            const look = (lookDeg * Math.PI) / 180;
            const cant = (cantDeg * Math.PI) / 180;
            const limitDeg = cantDeg ? (Math.asin(Math.hypot(Math.sin(look), Math.cos(look) * Math.cos(cant))) * 180) / Math.PI : 90.0;
            const shot = exactShot(cantDeg, lookDeg, undefined, 300.0);
            const calc = new Calculator({ method });
            const [foundRange, foundAngle] = await calc.findMaxRange(shot);
            const foundFt = ft(foundRange);
            expect(foundFt).toBeGreaterThan(100.0);
            expect(deg(foundAngle)).toBeLessThanOrEqual(limitDeg + 1e-9);
            const bruteFt = await bruteForceMaxRangeFt(calc, shot, limitDeg);
            // The search stops at 1e-6 rad; the grid is refined to limit/192 deg, so it may be a hair below the maximum.
            expect(foundFt).toBeGreaterThanOrEqual(bruteFt * (1.0 - 1e-6));
            expectApprox(foundFt, bruteFt, { rel: 5e-3 });
        }
    );

    test.each([10.0, 45.0])("zero with a cant hits the target on the zero_angle of the engine (cant %f)", async (cantDeg) => {
        // (test_zero_edge_cases.py C21 shares this shot; kept here with the other cant solvers)
        const calc = new Calculator({ method });
        const shot = exactShot(cantDeg);
        const distance = UNew.Yard(100);
        shot.weapon.zeroElevation = UNew.Radian(0);
        shot.barrelElevation = await calc.zeroAngle(shot, distance);
        const [missFt] = await fireMissFt(calc, shot, distance);
        expectApprox(missFt, 0.0, { abs: HEIGHT_TOLERANCE_FT });
    });

    // endregion
});
