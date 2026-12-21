import { describe, expect, test } from "@jest/globals";
import {
    Angular,
    Distance,
    Energy,
    Pressure,
    Temperature,
    Velocity,
    Weight,
    UNew,
    Unit,
    type AngularUnit,
    type DistanceUnit,
    type VelocityUnit,
    type WeightUnit,
    type TemperatureUnit,
    type PressureUnit,
    type EnergyUnit,
    UnitProps,
    unitTypeCoerce,
} from "../src";

describe("Unit back'n'forth", () => {
    function backAndForth<AllowedUnitT extends Unit>(value: number, units: AllowedUnitT): void {
        const u = UNew[units](value);
        const v = u.In(units);

        expect(v).toBeCloseTo(value, 7);

        test(`Read back failed for ${UnitProps[units].name}`, () => {
            expect(v).toBeCloseTo(value, 7);
        });

        test(`Conversion ${UnitProps[units].name}`, () => {
            expect(u.to(units).rawValue).toBeCloseTo(u.rawValue, 7);
        });
    }

    function backAndForthAll(unitList: Unit[]): void {
        unitList.forEach((unit) => {
            backAndForth(3, unit);
        });
    }

    describe("Angular", () => {
        backAndForthAll([Unit.Degree, Unit.MOA, Unit.MRad, Unit.MIL, Unit.Radian, Unit.Thousand]);
    });

    describe("Distance", () => {
        backAndForthAll([
            Unit.Centimeter,
            Unit.Foot,
            Unit.Inch,
            Unit.Kilometer,
            Unit.Line,
            Unit.Meter,
            Unit.Millimeter,
            Unit.Mile,
            Unit.NauticalMile,
            Unit.Yard,
        ]);
    });

    describe("Energy", () => {
        backAndForthAll([Unit.FootPound, Unit.Joule]);
    });

    describe("Pressure", () => {
        backAndForthAll([Unit.Bar, Unit.hPa, Unit.MmHg, Unit.InHg]);
    });

    describe("Temperature", () => {
        backAndForthAll([Unit.Fahrenheit, Unit.Kelvin, Unit.Celsius, Unit.Rankin]);
    });

    describe("Velocity", () => {
        backAndForthAll([Unit.FPS, Unit.KMH, Unit.KT, Unit.MPH, Unit.MPS]);
    });

    describe("Weight", () => {
        backAndForthAll([
            Unit.Grain,
            Unit.Gram,
            Unit.Kilogram,
            Unit.Newton,
            Unit.Ounce,
            Unit.Pound,
        ]);
    });
});

describe("Unit coercion", () => {
    test("Distance as number", () => {
        const unit = unitTypeCoerce<DistanceUnit, Distance>(10, Distance, Unit.Yard);
        expect(unit.In(Unit.Yard)).toBeCloseTo(10, 7);
    });

    test("Distance as instance", () => {
        const unit = unitTypeCoerce<DistanceUnit, Distance>(UNew.Yard(10), Distance, Unit.Yard);
        expect(unit.In(Unit.Yard)).toBeCloseTo(10, 7);
    });

    test("Angular as number", () => {
        const unit = unitTypeCoerce<AngularUnit, Angular>(45, Angular, Unit.Degree);
        expect(unit.In(Unit.Degree)).toBeCloseTo(45, 7);
    });

    test("Angular as instance", () => {
        const unit = unitTypeCoerce<AngularUnit, Angular>(UNew.Degree(45), Angular, Unit.Degree);
        expect(unit.In(Unit.Degree)).toBeCloseTo(45, 7);
    });

    test("Velocity as number", () => {
        const unit = unitTypeCoerce<VelocityUnit, Velocity>(2800, Velocity, Unit.FPS);
        expect(unit.In(Unit.FPS)).toBeCloseTo(2800, 7);
    });

    test("Weight as instance", () => {
        const unit = unitTypeCoerce<WeightUnit, Weight>(UNew.Grain(150), Weight, Unit.Grain);
        expect(unit.In(Unit.Grain)).toBeCloseTo(150, 7);
    });

    test("Temperature as number", () => {
        const unit = unitTypeCoerce<TemperatureUnit, Temperature>(59, Temperature, Unit.Fahrenheit);
        expect(unit.In(Unit.Fahrenheit)).toBeCloseTo(59, 7);
    });

    test("Pressure as instance", () => {
        const unit = unitTypeCoerce<PressureUnit, Pressure>(UNew.InHg(29.92), Pressure, Unit.InHg);
        expect(unit.In(Unit.InHg)).toBeCloseTo(29.92, 7);
    });

    test("Energy as number", () => {
        const unit = unitTypeCoerce<EnergyUnit, Energy>(2500, Energy, Unit.FootPound);
        expect(unit.In(Unit.FootPound)).toBeCloseTo(2500, 7);
    });

    test("Invalid value (string)", () => {
        expect(() =>
            // @ts-expect-error - Testing invalid input
            unitTypeCoerce<DistanceUnit, Distance>("invalid", Distance, Unit.Yard)
        ).toThrow(`Instance must be a type of Distance or 'number'`);
    });

    test("Undefined value", () => {
        expect(() =>
            // @ts-expect-error - Testing invalid input
            unitTypeCoerce<DistanceUnit, Distance>(undefined, Distance, Unit.Yard)
        ).toThrow(`Instance must be a type of Distance or 'number'`);
    });

    test("Null value", () => {
        // @ts-expect-error - Testing invalid input
        expect(() => unitTypeCoerce<DistanceUnit, Distance>(null, Distance, Unit.Yard)).toThrow(
            `Instance must be a type of Distance or 'number'`
        );
    });
});

// ---------------------------------------------------------------------------
// Ported from py-ballisticcalc master tests/test_units.py (engine-independent
// parts that have a js counterpart): TestAngular.test_angle_truncation,
// TestExactConversionFactors, plus the exact Angular factors of unit.py.
// ---------------------------------------------------------------------------

/** Exact rational helper (BigInt) so the expected factors come from the SI/legal definitions. */
class Frac {
    constructor(
        readonly n: bigint,
        readonly d: bigint = 1n
    ) {}
    static of(n: number | bigint, d: number | bigint = 1): Frac {
        return new Frac(BigInt(n), BigInt(d));
    }
    mul(o: Frac): Frac {
        return new Frac(this.n * o.n, this.d * o.d);
    }
    div(o: Frac): Frac {
        return new Frac(this.n * o.d, this.d * o.n);
    }
    toNumber(): number {
        const scale = 10n ** 40n;
        return Number((this.n * scale) / this.d) / Number(scale);
    }
}

describe("Exact conversion factors (py master TestExactConversionFactors)", () => {
    const LB_KG = Frac.of(45359237, 10 ** 8); // 1 lb = 0.45359237 kg
    const G0 = Frac.of(980665, 10 ** 5); // standard gravity, m/s2
    const INCH = Frac.of(254, 10 ** 4); // m
    const MMHG_PA = Frac.of(101325, 760); // mmHg as the torr
    const FOOT = Frac.of(3048, 10000);

    const cases: [string, Unit, Frac][] = [
        // velocity, raw m/s
        ["Velocity.MPH", Unit.MPH, Frac.of(1609344, 1000).div(Frac.of(3600))],
        ["Velocity.KT", Unit.KT, Frac.of(1852, 3600)],
        ["Velocity.FPS", Unit.FPS, Frac.of(3048, 10000)],
        // weight, raw grains (1 gr = 1/7000 lb)
        ["Weight.Gram", Unit.Gram, Frac.of(7000).div(LB_KG.mul(Frac.of(1000)))],
        ["Weight.Kilogram", Unit.Kilogram, Frac.of(7000).div(LB_KG)],
        ["Weight.Newton", Unit.Newton, Frac.of(7000).div(LB_KG.mul(G0))],
        ["Weight.Pound", Unit.Pound, Frac.of(7000)],
        // distance, raw inches
        ["Distance.NauticalMile", Unit.NauticalMile, Frac.of(1852).div(INCH)],
        // pressure, raw mmHg
        ["Pressure.Bar", Unit.Bar, Frac.of(100000).div(MMHG_PA)],
        ["Pressure.hPa", Unit.hPa, Frac.of(100).div(MMHG_PA)],
        ["Pressure.PSI", Unit.PSI, LB_KG.mul(G0).div(INCH).div(INCH).div(MMHG_PA)],
        ["Pressure.InHg", Unit.InHg, Frac.of(254, 10)],
        // energy, raw foot-pounds
        ["Energy.Joule", Unit.Joule, Frac.of(1).div(FOOT.mul(LB_KG).mul(G0))],
    ];

    test.each(cases)("%s factor is exact", (_name, unit, expected) => {
        const raw = UNew[unit](1).rawValue;
        const exp = expected.toNumber();
        expect(Math.abs(raw - exp) / Math.abs(exp)).toBeLessThanOrEqual(1e-15);
    });

    test("Angular factors of unit.py (linear inch/100yd and cm/100m)", () => {
        const PI = Math.PI;
        const exp: [Unit, number][] = [
            [Unit.Radian, 1],
            [Unit.Degree, PI / 180],
            [Unit.MOA, PI / (60 * 180)],
            [Unit.MIL, PI / 3200],
            [Unit.MRad, 1 / 1000],
            [Unit.Thousand, PI / 3000],
            [Unit.InchesPer100Yd, 1 / 3600],
            [Unit.CmPer100M, 1 / 10000],
            [Unit.OClock, PI / 6],
        ];
        for (const [u, e] of exp) {
            expect(Math.abs(UNew[u](1).rawValue - e) / e).toBeLessThanOrEqual(1e-15);
        }
    });

    test("Distance / Weight / Time-independent integer factors", () => {
        expect(UNew[Unit.Foot](1).rawValue).toBe(12);
        expect(UNew[Unit.Yard](1).rawValue).toBe(36);
        expect(UNew[Unit.Mile](1).rawValue).toBe(63360);
        expect(UNew[Unit.Ounce](1).rawValue).toBe(437.5);
        expect(UNew[Unit.Pound](1).rawValue).toBe(7000);
        expect(UNew[Unit.Line](1).rawValue).toBeCloseTo(0.1, 15);
    });

    test("round trip is the inverse of the exact factor", () => {
        for (const u of [Unit.FPS, Unit.MPH, Unit.KT, Unit.Gram, Unit.Kilogram, Unit.Newton, Unit.Pound]) {
            expect(Math.abs(UNew[u](123.456).In(u) - 123.456)).toBeLessThan(1e-12);
        }
        expect(Math.abs(UNew[Unit.NauticalMile](7.5).In(Unit.NauticalMile) - 7.5)).toBeLessThan(1e-12);
    });
});

describe("Angular normalisation to (-pi, pi] (py master test_angle_truncation)", () => {
    test("540 deg == 180 deg and -270 deg == 90 deg", () => {
        expect(UNew[Unit.Degree](540).rawValue).toBeCloseTo(UNew[Unit.Degree](180).rawValue, 12);
        expect(UNew[Unit.Degree](-270).rawValue).toBeCloseTo(UNew[Unit.Degree](90).rawValue, 12);
    });

    test("-180 deg maps to +pi (interval is half-open)", () => {
        expect(UNew[Unit.Degree](-180).rawValue).toBeCloseTo(Math.PI, 12);
        expect(UNew[Unit.Degree](180).rawValue).toBeCloseTo(Math.PI, 12);
    });

    test("270 deg wraps to -90 deg", () => {
        expect(UNew[Unit.Degree](270).rawValue).toBeCloseTo(-Math.PI / 2, 12);
    });

    test("small angles are untouched", () => {
        expect(UNew[Unit.Degree](-45).rawValue).toBeCloseTo(-Math.PI / 4, 15);
        expect(UNew[Unit.Radian](0).rawValue).toBe(0);
    });

    // Expected values computed with unit.py of py_ballisticcalc master: r = (x + pi) % (2 pi) - pi; r if r > -pi else pi.
    test.each([
        [Math.PI, Math.PI],
        [-Math.PI, Math.PI],
        [2 * Math.PI, 0],
        [3 * Math.PI, Math.PI],
        [0, 0],
        [1e20, -1.2460027432731557],
        [-1e20, 1.2460027432731557],
        [NaN, Math.PI], // silent, as in Python
        [Infinity, Math.PI],
        [-Infinity, Math.PI],
    ])("radians %p normalise to %p exactly (as py master)", (x, expected) => {
        expect(UNew[Unit.Radian](x).rawValue).toBe(expected);
    });

    test("-0 is 0 (Object.is, as py master)", () => {
        expect(Object.is(UNew[Unit.Radian](-0).rawValue, 0)).toBe(true);
    });

    test("in-range values skip the round trip (documented difference: not bit-identical to py for tiny angles)", () => {
        expect(UNew[Unit.Radian](1e-300).rawValue).toBe(1e-300); // py gives 0.0
        expect(UNew[Unit.Radian](0.5).rawValue).toBe(0.5);
    });
});
