/**
 * The accuracy of the adaptive methods against a fine RK4 reference: tests/test_cashkarp.py, test_dormand_prince.py and
 * test_tsitouras.py of py_ballisticcalc master, same shot, bounds and tolerances. (The public API, invalid tolerances and
 * "tighter tolerances take more steps" parts of those files are in engine-config.test.ts.)
 *
 * Not ported: `test_matches_scipy_rk45_when_available` (compares with the SciPy engine; there is none in js).
 */
import { describe, expect, test } from "@jest/globals";
import { WASM_AVAILABLE } from "./wasmAvailable";
import { Ammo, Atmo, DragModel, DragTables, IntegrationMethod, TrajFlag, UNew, Unit, Velocity, Weapon, Wind } from "../src";
import type { HitResult } from "../src";
import { Calculator } from "../src/interface";
import { Shot } from "../src/shot";

function makeShot(): Shot {
    return new Shot({
        ammo: new Ammo({ dm: new DragModel({ bc: 0.22, dragTable: DragTables.G7 }), mv: UNew.MPS(800) }),
        weapon: new Weapon({ zeroElevation: UNew.MOA(3) }),
        atmo: Atmo.icao(),
    });
}

const integrate = (calc: Calculator, shot: Shot, range = 2000, step = 100) =>
    calc.fire({ shot, trajectoryRange: UNew.Meter(range), trajectoryStep: UNew.Meter(step), filterFlags: TrajFlag.ALL, denseOutput: true });

/** The reference: a fine RK4 (`cStepMultiplier` 0.1). */
const reference = (shot: Shot, range?: number, step?: number) => integrate(new Calculator({ method: IntegrationMethod.RK4, config: { stepMultiplier: 0.1 } }), shot, range, step);

/** `max(abs(a.x.raw_value - b.x.raw_value))` over the samples (raw: inches for a distance, m/s for a velocity). */
function maxDiff(actual: HitResult, ref: HitResult, value: (r: HitResult["samples"][number]) => number): number {
    expect(actual.samples.length).toBe(ref.samples.length);
    return Math.max(...actual.samples.map((a, i) => Math.abs(value(a) - value(ref.samples[i]))));
}
const heightIn = (r: HitResult["samples"][number]) => r.height.In(Unit.Inch);
/** (a velocity's raw value is meters per second) */
const velocityMps = (r: HitResult["samples"][number]) => r.velocity.In(Velocity.MPS);
const windageIn = (r: HitResult["samples"][number]) => r.windage.In(Unit.Inch);

/** The events keyed by flag (the last wins, as in the Python dict), their distances in inches. */
function eventDistances(hit: HitResult): Map<number, number> {
    return new Map(hit.events.map((e) => [e.flag as number, e.distance.In(Unit.Inch)]));
}

function expectEventsClose(actual: HitResult, ref: HitResult, bound: number) {
    const a = eventDistances(actual);
    const r = eventDistances(ref);
    expect([...a.keys()].sort()).toEqual([...r.keys()].sort());
    for (const [flag, distance] of a) expect(Math.abs(distance - r.get(flag)!)).toBeLessThan(bound);
}

(WASM_AVAILABLE ? describe : describe.skip)("adaptive methods against a fine RK4", () => {
    test("Cash-Karp: the default tolerances remain close to a fine RK4 reference", async () => {
        const shot = makeShot();
        const ref = await reference(shot);
        const calc = new Calculator({ method: IntegrationMethod.CASH_KARP });
        const result = await integrate(calc, shot);
        expect(calc.relativeTolerance).toBe(1e-6);
        expect(calc.absoluteTolerance).toBe(1e-6);
        expect(maxDiff(result, ref, heightIn)).toBeLessThan(0.06);
        expect(maxDiff(result, ref, velocityMps)).toBeLessThan(0.03);
        expectEventsClose(result, ref, 2.5);
    });

    test.each([1e-6, 1e-7, 1e-8, 1e-9])("Cash-Karp: every adaptive tolerance in its real operating range stays within the same bounds (rtol %s)", async (rtol) => {
        // Bounds are deliberately not tightened per tolerance: height/velocity accuracy plateaus once the tolerance is tight enough, and
        // the accuracy of the event roots does not improve monotonically with it (it depends on where the accepted step boundaries fall).
        const shot = makeShot();
        const ref = await reference(shot);
        const result = await integrate(new Calculator({ method: IntegrationMethod.CASH_KARP, config: { relativeTolerance: rtol } }), shot);
        expect(maxDiff(result, ref, heightIn)).toBeLessThan(0.1);
        expect(maxDiff(result, ref, velocityMps)).toBeLessThan(0.05);
        expectEventsClose(result, ref, 2.5);
    });

    test("the tolerances reach the engine: a tighter one takes more accepted steps than the default (would fail if they were dropped)", async () => {
        const shot = makeShot();
        const byDefault = new Calculator({ method: IntegrationMethod.CASH_KARP });
        const tight = new Calculator({ method: IntegrationMethod.CASH_KARP, config: { relativeTolerance: 1e-9, absoluteTolerance: 1e-9 } });
        await integrate(byDefault, shot);
        await integrate(tight, shot);
        expect(tight.getStepStats()[0]).toBeGreaterThan(byDefault.getStepStats()[0]);
    });

    describe.each([
        ["Dormand-Prince", IntegrationMethod.DOPRI],
        ["Tsitouras", IntegrationMethod.TSITOURAS],
    ] as const)("%s", (_name, method) => {
        test("the trajectory is within a conservative RK4 bound", async () => {
            const shot = makeShot();
            const ref = await reference(shot);
            const result = await integrate(new Calculator({ method }), shot);
            expect(maxDiff(result, ref, heightIn)).toBeLessThan(0.5);
            expect(maxDiff(result, ref, velocityMps)).toBeLessThan(0.1);
            expectEventsClose(result, ref, 3.0);
        });

        test("a wind transition has no stale FSAL derivative", async () => {
            const shot = makeShot();
            shot.winds = [
                new Wind({ velocity: UNew.MPS(0), directionFrom: UNew.Degree(90), untilDistance: UNew.Meter(40) }),
                new Wind({ velocity: UNew.MPS(12), directionFrom: UNew.Degree(270), untilDistance: UNew.Meter(2000) }),
            ];
            const calc = new Calculator({ method });
            const result = await integrate(calc, shot, 1000, 50);
            const ref = await reference(shot, 1000, 50);
            expect(calc.getStepStats()[0]).toBeGreaterThan(0);
            expect(maxDiff(result, ref, windageIn)).toBeLessThan(0.5);
        });
    });
});
