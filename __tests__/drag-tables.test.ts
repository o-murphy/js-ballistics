import { describe, expect, test } from "@jest/globals";
import { BCPoint, DragModel, DragModelMultiBC, DragTables, UNew, makeDataPoints } from "../src";
import { linearInterpolation } from "../src/drag_model";

// Ported from py-ballisticcalc master tests/test_drag_tables.py (+ the test_mbc.py validation parts
// that are engine independent).

const tables = Object.entries(DragTables).sort(([a], [b]) => a.localeCompare(b));

test("discovery includes the core tables", () => {
    const names = tables.map(([n]) => n);
    expect(names.length).toBeGreaterThan(0);
    expect(names).toContain("G1");
    expect(names).toContain("G7");
    // the Python spec ships exactly these standard tables
    expect(names).toEqual(["G1", "G2", "G5", "G6", "G7", "G8", "GI", "GS", "RA4"]);
});

describe.each(tables)("drag table %s", (name, table) => {
    test("sorted, strictly monotone Mach", () => {
        const mach = makeDataPoints(table).map((p) => p.Mach);
        expect(mach).toEqual([...mach].sort((a, b) => a - b));
        expect(new Set(mach).size).toBe(mach.length);
    });

    test("CD within reasonable bounds", () => {
        for (const p of makeDataPoints(table)) {
            expect(p.CD).toBeGreaterThan(0);
            expect(p.CD).toBeLessThan(2);
        }
    });

    test("interpolation continuity at breakpoints", () => {
        const data = makeDataPoints(table);
        for (let i = 1; i < data.length - 1; i++) {
            const [x0, y0] = [data[i - 1].Mach, data[i - 1].CD];
            const [x1, y1] = [data[i].Mach, data[i].CD];
            const [x2, y2] = [data[i + 1].Mach, data[i + 1].CD];
            if (x1 === x0 || x2 === x1) continue;
            const eps = 1e-6;
            const yLeft = y0 + ((y1 - y0) / (x1 - x0)) * (x1 - x0 - eps);
            const yRight = y1 + ((y2 - y1) / (x2 - x1)) * eps;
            expect(Number.isFinite(yLeft) && Number.isFinite(yRight)).toBe(true);
            expect(Math.abs(yLeft - y1)).toBeLessThan(0.01);
            expect(Math.abs(yRight - y1)).toBeLessThan(0.01);
        }
        expect(name.length).toBeGreaterThan(0);
    });
});

describe("makeDataPoints", () => {
    test("type errors", () => {
        // @ts-expect-error - invalid input on purpose
        expect(() => makeDataPoints([{ Mach: 1.0 }])).toThrow(TypeError);
        // @ts-expect-error - invalid input on purpose
        expect(() => makeDataPoints([{ CD: 0.1 }])).toThrow(TypeError);
        // @ts-expect-error - invalid input on purpose
        expect(() => makeDataPoints(["bad"])).toThrow(TypeError);
    });

    test("a named table is returned as a copy (multi-BC must not corrupt the global table)", () => {
        const before = DragTables.G7.map((p) => p.CD);
        DragModelMultiBC({
            bcPoints: [new BCPoint({ BC: 0.2, V: UNew.MPS(300) }), new BCPoint({ BC: 0.25, V: UNew.MPS(600) })],
            dragTable: "G7",
        });
        const dm = new DragModel({ bc: 0.3, dragTable: "G7" });
        dm.dragTable[0].CD = 99;
        expect(DragTables.G7.map((p) => p.CD)).toEqual(before);
    });
});

describe("DragModel / BCPoint (Python spec)", () => {
    test("repr-like string and one-point table extension", () => {
        const dm = new DragModel({
            bc: 0.2,
            dragTable: [
                { Mach: 0.5, CD: 0.3 },
                { Mach: 1.5, CD: 0.2 },
            ],
        });
        expect(dm.toString().startsWith("DragModel(")).toBe(true);

        const one = new DragModel({ bc: 1, dragTable: [{ Mach: 1, CD: 0.3 }] });
        expect(one.dragTable).toEqual([
            { Mach: 1, CD: 0.3 },
            { Mach: 1.1, CD: 0.3 },
        ]);
    });

    test("empty table and non-positive BC", () => {
        expect(() => new DragModel({ bc: 0.2, dragTable: [] })).toThrow("Received empty drag table");
        expect(() => new DragModel({ bc: 0, dragTable: DragTables.G7 })).toThrow(
            "Ballistic coefficient must be positive"
        );
    });

    test("BCPoint: a plain 0 means 'not specified', as in Python", () => {
        expect(() => new BCPoint({ BC: 0.1, Mach: 0 })).toThrow("One of 'Mach' and 'V' must be specified");
        expect(() => new BCPoint({ BC: 0.1, V: 0 })).toThrow("One of 'Mach' and 'V' must be specified");
        expect(() => new BCPoint({ BC: 0.1, Mach: 1, V: 0 })).not.toThrow();
        expect(new BCPoint({ BC: 0.1, Mach: 1.5 }).Mach).toBe(1.5);
    });
});

describe("linearInterpolation validation (py TestLinearInterpolationValidation)", () => {
    test("xp must be strictly increasing", () => {
        expect(() => linearInterpolation([0.0, 0.5, 1.0], [0.0, 0.0, 1.0], [1.0, 2.0, 3.0])).toThrow(
            /xp must be strictly increasing/
        );
    });
    test("xp unsorted raises", () => {
        expect(() => linearInterpolation([0.0, 0.5, 1.0], [0.0, 2.0, 1.0], [1.0, 2.0, 3.0])).toThrow(
            /xp must be strictly increasing/
        );
    });
    test("values and clamping", () => {
        expect(linearInterpolation([-1, 0.5, 3], [0, 1], [10, 20])).toEqual([10, 15, 20]);
    });
});
