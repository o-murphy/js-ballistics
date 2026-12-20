/**
 * Boundaries of the conditions and helpers: tests/test_extremes.py, test_wind.py and test_drag_tables.py of py_ballisticcalc master.
 *
 * Not ported (no js counterpart): `test_altitude_reuse_window_edges` and `test_temperature_at_altitude_floor`
 * (`get_density_and_mach_for_altitude` / `temperature_at_altitude` of `Atmo`: the altitude lookup is inside bclibc);
 * `TestWindVectors` (`Wind.vector`: the module takes the wind as velocity and direction, there is no vector property);
 * `TestHelpersVacuum` (`py_ballisticcalc.helpers`: there is no helpers module); `TestUnitsDivisionErrors` (no division of
 * dimensions); `TestWindSock` `test_windsock_switches_vectors_at_thresholds` (the private `_WindSock`; the switch itself is what
 * the multiple_wind tests of computer.test.ts check); test_config_branches.py and test_config_loader.py (`basicConfig` and its TOML
 * loader: js has no config file); test_calc_serialization.py (pickling a Calculator to joblib workers, see below).
 */
import { describe, expect, test } from "@jest/globals";
import { WASM_AVAILABLE } from "./wasmAvailable";
import { methods } from "./integrationMethods";
import { expectApprox } from "./_approx";
import { Ammo, Atmo, DragModel, DragTables, makeDataPoints, UNew, Unit, Weapon, Wind } from "../src";
import Vector from "../src/vector";
import { WasmManager } from "../src/_wasm";
import { Calculator } from "../src/interface";
import { Shot } from "../src/shot";

describe("TestAtmoBoundaries", () => {
    test("the humidity accepts a fraction and a percent", () => {
        const a = Atmo.icao();
        a.humidity = 50; // set as percent -> stored as fraction
        expectApprox(a.humidity, 0.5, { abs: 1e-12 });
        a.humidity = 0.25; // set as fraction -> stored unchanged
        expectApprox(a.humidity, 0.25, { abs: 1e-12 });
    });

    test.each([-0.01, -10, 100.01, 1e6])("a humidity out of range raises (%f)", (bad) => {
        const a = Atmo.icao();
        expect(() => {
            a.humidity = bad;
        }).toThrow();
    });
});

describe("Shot defaults", () => {
    test("a Shot without a weapon has a default Weapon (as Shot(ammo=...) of Python)", () => {
        const shot = new Shot({ ammo: new Ammo({ dm: new DragModel({ bc: 0.22, dragTable: DragTables.G7 }), mv: UNew.FPS(2600) }) });
        expect(shot.weapon).toBeInstanceOf(Weapon);
        expect(shot.weapon.sightHeight.In(Unit.Foot)).toBe(0);
        expect(shot.weapon.zeroElevation.In(Unit.Radian)).toBe(0);
    });
});

describe("TestVectorEdge", () => {
    test("normalize of a near-zero vector returns it unchanged", () => {
        const eps = 1e-12;
        const v = new Vector(eps, -eps, eps);
        const n = v.norm();
        // Threshold in implementation is 1e-10
        expect([n.x, n.y, n.z]).toEqual([v.x, v.y, v.z]);
    });
});

describe("TestVectorLargeMagnitude", () => {
    test("a large magnitude does not raise (hypot returns inf for extremely large values)", () => {
        const m = new Vector(1e308, 1e308, 1e308).mag();
        expect(Number.isFinite(m) || m === Infinity).toBe(true);
    });
});

describe("TestInterpolationTightSpacing", () => {
    test("a three-point PCHIP over a tiny interval does not raise and stays within the envelope", async () => {
        const bclibc = await WasmManager.init();
        // Very tight spacing between the first two points: (x0, y0), (x1, y1), (x2, y2) = (0, 0), (1e-12, 1e-12), (1, 1)
        const y = bclibc.interpolate3pt(5e-13, 0.0, 1e-12, 1.0, 0.0, 1e-12, 1.0);
        expect(y).toBeGreaterThanOrEqual(0.0 - 1e-12);
        expect(y).toBeLessThanOrEqual(1.0 + 1e-12);
    });
});

describe("TestWindMaxDistance", () => {
    test("a custom max distance is used for the default until distance", () => {
        const w = new Wind({ velocity: UNew.FPS(1), directionFrom: UNew.Degree(0), maxDistanceFeet: 12345 });
        expect(w.untilDistance.In(Unit.Foot)).toBe(12345);
    });

    test("a custom max distance belongs to its wind: the default of the next one is unchanged", () => {
        new Wind({ velocity: UNew.FPS(1), maxDistanceFeet: 12345 });
        const other = new Wind({ velocity: UNew.FPS(1) });
        expect(other.untilDistance.In(Unit.Foot)).toBe(1e8);
        expect(other.toWasmWind().MAX_DISTANCE_FEET).toBe(1e8);
        expect(Wind.MAX_DISTANCE_FEET).toBe(1e8);
    });
});

describe("TestWindSock", () => {
    test("winds are sorted by until_distance", () => {
        const winds = [
            new Wind({ velocity: UNew.MPS(0), directionFrom: UNew.Degree(90), untilDistance: UNew.Meter(100) }),
            new Wind({ velocity: UNew.MPS(1), directionFrom: UNew.Degree(60), untilDistance: UNew.Meter(300) }),
            new Wind({ velocity: UNew.MPS(2), directionFrom: UNew.Degree(30), untilDistance: UNew.Meter(200) }),
            new Wind({ velocity: UNew.MPS(2), directionFrom: UNew.Degree(30), untilDistance: UNew.Meter(50) }),
        ];
        const shot = new Shot({ ammo: new Ammo({ dm: new DragModel({ bc: 0.22, dragTable: DragTables.G7 }), mv: UNew.FPS(2600) }), winds });
        const sorted = shot.winds;
        expect(sorted[0]).toBe(winds[3]);
        expect(sorted[1]).toBe(winds[0]);
        expect(sorted[2]).toBe(winds[2]);
        expect(sorted[3]).toBe(winds[1]);
    });
});

// region test_drag_tables.py

const tables = Object.entries(DragTables).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

describe("drag tables", () => {
    test("discovery includes the core tables, and the 9 tables of py_ballisticcalc", () => {
        const names = tables.map(([name]) => name);
        expect(names).toContain("G1");
        expect(names).toContain("G7");
        // get_drag_tables_names() of py_ballisticcalc master
        expect(names).toEqual(["G1", "G2", "G5", "G6", "G7", "G8", "GI", "GS", "RA4"]);
    });

    test.each(tables)("%s: Mach is sorted, with no duplicates", (name, table) => {
        const mach = makeDataPoints(table).map((p) => p.Mach);
        expect(mach).toEqual([...mach].sort((a, b) => a - b));
        expect(new Set(mach).size).toBe(mach.length);
    });

    test.each(tables)("%s: CD is within reasonable bounds", (name, table) => {
        expect(makeDataPoints(table).every((p) => p.CD > 0.0 && p.CD < 2.0)).toBe(true);
    });

    test.each(tables)("%s: the interpolation is continuous at the breakpoints", (name, table) => {
        const data = makeDataPoints(table);
        // For each interior breakpoint, check left/right linear segments meet within small epsilon.
        for (let i = 1; i < data.length - 1; i++) {
            const [x0, y0] = [data[i - 1].Mach, data[i - 1].CD];
            const [x1, y1] = [data[i].Mach, data[i].CD];
            const [x2, y2] = [data[i + 1].Mach, data[i + 1].CD];
            if (x1 === x0 || x2 === x1) continue;
            const mLeft = (y1 - y0) / (x1 - x0);
            const mRight = (y2 - y1) / (x2 - x1);
            // Evaluate approaching the breakpoint from both sides
            const eps = 1e-6;
            const yLeft = y0 + mLeft * (x1 - x0 - eps);
            const yRight = y1 + mRight * eps;
            expect(Number.isFinite(yLeft) && Number.isFinite(yRight)).toBe(true);
            expect(Math.abs(yLeft - y1)).toBeLessThan(0.01);
            expect(Math.abs(yRight - y1)).toBeLessThan(0.01);
        }
    });

    test("every table's data are those of py_ballisticcalc master (a drag model by name takes RA4)", () => {
        expect(makeDataPoints("RA4")).toHaveLength(87);
        expect(new DragModel({ bc: 0.3, dragTable: DragTables.RA4 }).dragTable.length).toBe(87);
    });
});

// endregion

// region test_calc_serialization.py

// Python pickles a Calculator (an engine class and a config) to two joblib worker processes, once per task or once for all of them.
// The js counterpart of "one calculator, many concurrent calls": calls that are in flight at the same time on one Calculator (and on
// several) do not disturb each other. (Pickling itself has no counterpart.)
(WASM_AVAILABLE ? describe : describe.skip).each(methods)("concurrent use of a calculator $name", ({ method }) => {
    const create = () =>
        new Shot({
            ammo: new Ammo({ dm: new DragModel({ bc: 0.759, dragTable: DragTables.G1, weight: UNew.Gram(188.5), diameter: UNew.Millimeter(23), length: UNew.Millimeter(108.2) }), mv: UNew.MPS(930) }),
        });
    const lastDistanceM = async (calc: Calculator, distanceM: number) => {
        const shot = create();
        shot.relativeAngle = UNew.Degree(30);
        const hit = await calc.fire({ shot, trajectoryRange: UNew.Meter(distanceM), raiseRangeError: false });
        return hit.records[hit.records.length - 1].distance.In(Unit.Meter);
    };

    test("one calculator, nine calls at once, give what the calls one after the other give", async () => {
        const config = { minimumVelocity: 0 };
        const distances = Array.from({ length: 9 }, (_, i) => (i + 1) ** 2);
        const shared = new Calculator({ method, config });
        const together = await Promise.all(distances.map((d) => lastDistanceM(shared, d)));
        const apart: number[] = [];
        for (const d of distances) apart.push(await lastDistanceM(new Calculator({ method, config }), d));
        expect(together).toEqual(apart);
    });
});

// endregion
