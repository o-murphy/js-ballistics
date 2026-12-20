/**
 * A vacuum is drag-free flight, not an error: tests/test_vacuum.py of py_ballisticcalc master, same shot, expected closed forms and
 * tolerances, on all six integration methods (Euler 0.5 ft, Verlet 5e-2 ft, the others 1e-3 ft).
 *
 * Not ported: the `get_density_and_mach_for_altitude` calls of `test_vacuum_construction` (the density lookup by altitude is inside
 * bclibc; the flight tests below reach it, since the shot leaves the 30 ft fast path); `_skip_if_native` (tiny_bclibc).
 */
import { describe, expect, test } from "@jest/globals";
import { WASM_AVAILABLE } from "./wasmAvailable";
import { methods } from "./integrationMethods";
import { expectApprox } from "./_approx";
import { Ammo, Atmo, cGravityImperial, DragModel, DragTables, IntegrationMethod, Pressure, preferredUnits, Temperature, UNew, Unit, Vacuum, Velocity, Weapon } from "../src";
import { Calculator } from "../src/interface";
import { Shot } from "../src/shot";

const G = cGravityImperial; // ft/s^2
const V0 = 1000.0; // fps
const ANGLE_DEG = 30.0;
const VX = V0 * Math.cos((ANGLE_DEG * Math.PI) / 180);
const VY = V0 * Math.sin((ANGLE_DEG * Math.PI) / 180);
const APEX_FT = VY ** 2 / (2 * G); // ~ 777 ft, far beyond the 30 ft fast path of the atmosphere lookup

/** Flight vs the closed-form parabola, ft: exact integrators vs the finite-step Euler/Verlet limit. */
const TOL_FT: Record<number, number> = {
    [IntegrationMethod.RK4]: 1e-3,
    [IntegrationMethod.CASH_KARP]: 1e-3,
    [IntegrationMethod.DOPRI]: 1e-3,
    [IntegrationMethod.TSITOURAS]: 1e-3,
    [IntegrationMethod.EULER]: 0.5,
    [IntegrationMethod.VELOCITY_VERLET]: 5e-2,
};

function vacuumShot(angleDeg = ANGLE_DEG, v0 = V0): Shot {
    return new Shot({
        weapon: new Weapon({ sightHeight: UNew.Foot(0) }),
        ammo: new Ammo({ dm: new DragModel({ bc: 0.31, dragTable: DragTables.G7 }), mv: UNew.FPS(v0) }),
        atmo: new Vacuum(),
        relativeAngle: UNew.Degree(angleDeg),
    });
}

describe("a vacuum and a zero pressure", () => {
    test("Vacuum has zero density and a finite speed of sound; so has Atmo(pressure=0)", () => {
        const vac = new Vacuum();
        expect(vac.densityRatio).toBe(0.0);
        expect(Number.isFinite(vac.mach.In(Velocity.FPS))).toBe(true);
        expect(vac.mach.In(Velocity.FPS)).toBeGreaterThan(0);
        // A zero Pressure object is a vacuum request too (it used to divide by zero in the CIPM density formula)...
        const zeroP = new Atmo({ pressure: UNew.hPa(0), humidity: 50 });
        expect(zeroP.densityRatio).toBe(0.0);
        // ...and so is a plain 0 (it used to be silently replaced by the standard pressure).
        for (const atmo of [new Atmo({ pressure: 0 }), new Atmo({ pressure: 0.0, humidity: 50 }), new Atmo({ altitude: UNew.Meter(1000), pressure: 0 })]) {
            expect(atmo.densityRatio).toBe(0.0);
            expect(atmo._p0).toBe(0.0);
            expect(atmo.pressure.In(Pressure.hPa)).toBe(0.0);
            expect(Number.isFinite(atmo.mach.In(Velocity.FPS))).toBe(true);
            expect(atmo.mach.In(Velocity.FPS)).toBeGreaterThan(0);
        }
        // undefined still means "standard pressure".
        expect(new Atmo({ pressure: undefined }).densityRatio).toBeGreaterThan(0.9);
    });

    test("a plain 0 for temperature / powder temperature is 0 in the preferred unit; only undefined selects the default", () => {
        const stdT = Atmo.standardTemperature(UNew.Foot(0));
        const t0 = new Atmo({ temperature: 0 });
        expect(t0.temperature.In(preferredUnits.temperature)).toBe(0.0);
        expect(t0.temperature.In(Unit.Celsius)).not.toBe(stdT.In(Unit.Celsius));
        expectApprox(t0._t0, UNew.Fahrenheit(0).In(Temperature.Celsius), {});
        expect(new Atmo({ altitude: UNew.Meter(2000), temperature: 0 }).temperature.In(preferredUnits.temperature)).toBe(0.0);
        expectApprox(new Atmo({ temperature: undefined }).temperature.In(Temperature.Celsius), stdT.In(Temperature.Celsius), {});
        // Powder temperature: 0 is 0, undefined follows the ambient temperature.
        expect(new Atmo({ temperature: UNew.Celsius(20), powderTemperature: 0 }).powderTemp.In(preferredUnits.temperature)).toBe(0.0);
        const warm = new Atmo({ temperature: UNew.Celsius(20), powderTemperature: undefined });
        expect(warm.powderTemp.In(Unit.Celsius)).toBe(warm.temperature.In(Unit.Celsius));
        // Ammo: a plain 0 powder temperature is 0 in the preferred unit; undefined is the 15 C default.
        const dm = new DragModel({ bc: 0.31, dragTable: DragTables.G7 });
        expect(new Ammo({ dm, mv: UNew.FPS(800), powderTemp: 0 }).powderTemp.In(preferredUnits.temperature)).toBe(0.0);
        expectApprox(new Ammo({ dm, mv: UNew.FPS(800) }).powderTemp.In(Temperature.Celsius), 15, {});
        // Same for the ICAO factory
        expect(Atmo.icao({ temperature: 0 }).temperature.In(preferredUnits.temperature)).toBe(0.0);
        // Humidity 0 is 0 (that default was already explicit).
        expect(new Atmo({ humidity: 0 }).humidity).toBe(0.0);
        // altitude 0 is sea level, with or without undefined
        expect(new Atmo({ altitude: 0 }).altitude.In(Unit.Foot)).toBe(new Atmo({ altitude: undefined }).altitude.In(Unit.Foot));
    });

    test.each([
        ["Atmo(pressure=0)", () => new Atmo({ pressure: 0 })],
        ["Atmo(pressure=hPa(0))", () => new Atmo({ pressure: UNew.hPa(0) })],
        ["Vacuum()", () => new Vacuum()],
    ] as const)("a zero pressure is the same vacuum (%s)", (_name, make) => {
        const ref = new Vacuum();
        const atmo = make();
        expect(atmo.densityRatio).toBe(0.0);
        expect(ref.densityRatio).toBe(0.0);
        expectApprox(atmo.mach.In(Velocity.FPS), ref.mach.In(Velocity.FPS), { rel: 1e-6 });
    });
});

(WASM_AVAILABLE ? describe : describe.skip).each(methods)("vacuum flight $name", ({ method }) => {
    const calc = () => new Calculator({ method, config: { minimumVelocity: 0 } });
    const tol = TOL_FT[method];

    test("the trajectory is a parabola", async () => {
        const hit = await calc().fire({ shot: vacuumShot(), trajectoryRange: UNew.Foot(20000), trajectoryStep: UNew.Foot(2000), raiseRangeError: false });
        const rows = hit.records;
        expect(rows.length).toBeGreaterThanOrEqual(10);
        expect(Math.max(...rows.map((r) => r.height.In(Unit.Foot)))).toBeGreaterThan(30); // really leaves the fast path
        for (const r of rows) {
            const x = r.distance.In(Unit.Foot);
            const y = r.height.In(Unit.Foot);
            expect(Number.isFinite(y) && Number.isFinite(r.time)).toBe(true);
            expectApprox(y, (x * VY) / VX - (G * x ** 2) / (2 * VX ** 2), { abs: tol }, `x=${x}`);
            expectApprox(r.time, x / VX, { abs: tol / VX + 1e-4 }, `x=${x}`);
        }
    });

    test("integrate gives finite rows on the time grid", async () => {
        const hit = await calc().fire({ shot: vacuumShot(), trajectoryRange: UNew.Foot(20000), timeStep: 1.0, raiseRangeError: false });
        expect(hit.records.length).toBeGreaterThan(0);
        for (const r of hit.records) {
            const t = r.time;
            const x = r.distance.In(Unit.Foot);
            const y = r.height.In(Unit.Foot);
            expect([x, y, t].every(Number.isFinite)).toBe(true);
            expectApprox(x, VX * t, { abs: tol + 1e-3 });
            expectApprox(y, VY * t - (G * t * t) / 2, { abs: tol });
        }
    });

    test("find_apex", async () => {
        const apex = await calc().findApex(vacuumShot());
        expectApprox(apex.height.In(Unit.Foot), APEX_FT, { abs: Math.max(tol, 1e-2) });
        expectApprox(apex.time, VY / G, { abs: 1e-2 });
    });

    test("find_max_range", async () => {
        const [maxRange, angle] = await calc().findMaxRange(vacuumShot(0.0));
        expectApprox(angle.In(Unit.Degree), 45.0, { abs: 0.1 });
        expectApprox(maxRange.In(Unit.Foot), V0 ** 2 / G, { rel: 2e-3 });
    });

    test("the zero angle hits 300 m", async () => {
        const c = calc();
        const shot = vacuumShot(0.0);
        const target = UNew.Meter(300);
        const angle = await c.setWeaponZero(shot, target);
        const expected = 0.5 * Math.asin((G * target.In(Unit.Foot)) / V0 ** 2);
        expectApprox(angle.In(Unit.Radian), expected, { rel: 2e-3 });
        // Physical check: fire with that elevation and read the height at the target.
        const hit = await c.fire({ shot, trajectoryRange: target, trajectoryStep: target });
        expectApprox(hit.records[hit.records.length - 1].height.In(Unit.Foot), 0.0, { abs: 0.05 });
    });

    test("Atmo(pressure=0) (a plain number) is the same drag-free flight as Vacuum()", async () => {
        const shot = vacuumShot();
        shot.atmo = new Atmo({ pressure: 0 });
        const apex = await calc().findApex(shot);
        expectApprox(apex.height.In(Unit.Foot), APEX_FT, { abs: tol });
    });
});
