import { describe, expect, test } from "@jest/globals";
import { Ammo, DragModel, DragTables, UNew, Unit } from "../src";

// Ported from py-ballisticcalc master tests/test_munition.py (TestAmmoPowderSensitivity); the Sight tests have
// no js counterpart (js has no Sight class).
describe("Ammo powder sensitivity", () => {
    const dm = new DragModel({ bc: 0.3, dragTable: DragTables.G7 });

    test("calcPowderSens disallows zero velocity points", () => {
        const a = new Ammo({ dm, mv: UNew.MPS(0) });
        expect(() => a.calcPowderSens(UNew.MPS(300), UNew.Celsius(10))).toThrow(/positive muzzle velocities/);

        const a2 = new Ammo({ dm, mv: UNew.MPS(800) });
        expect(() => a2.calcPowderSens(UNew.MPS(0), UNew.Celsius(10))).toThrow(/positive muzzle velocities/);
    });

    test("formula: (dv / dT) * (15 / lower v) and the inverse velocity-for-temp", () => {
        const a = new Ammo({ dm, mv: UNew.MPS(800), powderTemp: UNew.Celsius(15), usePowderSensitivity: true });
        const mod = a.calcPowderSens(UNew.MPS(830), UNew.Celsius(30));
        expect(mod).toBeCloseTo((30 / 15) * (15 / 800), 12);
        expect(a.getVelocityForTemp(UNew.Celsius(30)).In(Unit.MPS)).toBeCloseTo(830, 9);
        a.usePowderSensitivity = false;
        expect(a.getVelocityForTemp(UNew.Celsius(-10)).In(Unit.MPS)).toBeCloseTo(800, 12);
    });

    test("identical velocity or temperature is rejected", () => {
        const a = new Ammo({ dm, mv: UNew.MPS(800), powderTemp: UNew.Celsius(15) });
        expect(() => a.calcPowderSens(UNew.MPS(800), UNew.Celsius(30))).toThrow();
        expect(() => a.calcPowderSens(UNew.MPS(830), UNew.Celsius(15))).toThrow();
    });
});
