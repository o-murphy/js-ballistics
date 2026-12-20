import { beforeEach, describe, expect, jest, test } from "@jest/globals";
import {
    Atmo,
    Vacuum,
    Temperature,
    Pressure,
    Velocity,
    UNew,
    Ammo,
    DragModel,
    DragTables,
    Weapon,
    IntegrationMethod,
} from "../src";
import { Calculator } from "../src/interface";
import { Shot } from "../src/shot";
import { testWasm } from "./wasmAvailable";
import { methods } from "./integrationMethods";

describe("Atmo Class Tests", () => {
    let standard: Atmo;
    let highICAO: Atmo;
    let highISA: Atmo;

    beforeEach(() => {
        standard = Atmo.standard();
        highICAO = Atmo.standard({ altitude: UNew.Foot(10000) });
        highISA = Atmo.standard({ altitude: UNew.Meter(1000) });
    });

    test("Standard atmosphere properties", () => {
        expect(standard.temperature.In(Temperature.Fahrenheit)).toBeCloseTo(59.0, 1);
        expect(standard.pressure.In(Pressure.hPa)).toBeCloseTo(1013.25, 1);
        expect(standard.densityImperial).toBeCloseTo(0.076474, 4);
    });

    test("High altitude properties (ICAO and ISA)", () => {
        // Ref https://www.engineeringtoolbox.com/standard-atmosphere-d_604.html
        expect(highICAO.temperature.In(Temperature.Fahrenheit)).toBeCloseTo(23.36, 1);
        expect(highICAO.densityRatio).toBeCloseTo(0.7387, 3);
        // Ref https://www.engineeringtoolbox.com/international-standard-atmosphere-d_985.html
        expect(highISA.pressure.In(Pressure.hPa)).toBeCloseTo(899, 0);
        expect(Math.abs(highISA.densityRatio - 0.9078658)).toBeLessThan(1e-4);
    });

    test("Mach calculations", () => {
        // Ref https://www.omnicalculator.com/physics/speed-of-sound
        expect(Atmo.machF(59)).toBeCloseTo(1116.15, 0);
        expect(Atmo.machF(10)).toBeCloseTo(1062.11, 0);
        expect(Atmo.machF(99)).toBeCloseTo(1158.39, 0);
        expect(highISA.mach.In(Velocity.MPS)).toBeCloseTo(336.4, 1);
        expect(Math.abs(Atmo.machC(-20) - 318.94)).toBeLessThan(0.1);
        expect(Atmo.machK(253.15)).toBeCloseTo(Atmo.machC(-20), 9);
    });

    test("mach below absolute zero warns and clamps", () => {
        const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
        try {
            expect(Atmo.machF(-1000.0)).toBeCloseTo(Atmo.machF(-130), 9);
            expect(Atmo.machC(-1000.0)).toBeGreaterThan(0);
            expect(warn).toHaveBeenCalledTimes(2);
        } finally {
            warn.mockRestore();
        }
    });

    test("altitude limit warns above the troposphere", () => {
        const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
        try {
            const [d, m] = new Atmo().getDensityAndMachForAltitude(100_000);
            expect(d).toBeGreaterThan(0);
            expect(m).toBeGreaterThan(0);
            expect(warn).toHaveBeenCalled();
        } finally {
            warn.mockRestore();
        }
    });

    test("temperature limit via extreme altitude is bounded", () => {
        const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
        try {
            const t = Atmo.icao().temperatureAtAltitude(1e9);
            expect(t).toBeGreaterThan(-273.15);
            expect(t).toBeCloseTo(Atmo.cLowestTempC, 9);
            expect(warn).toHaveBeenCalled();
        } finally {
            warn.mockRestore();
        }
    });

    test("changes with altitude (interpolated accessors)", () => {
        expect(standard.temperatureAtAltitude(5000)).toBeLessThan(standard.temperature.In(Temperature.Celsius));
        expect(standard.pressureAtAltitude(5000)).toBeLessThan(standard.pressure.In(Pressure.hPa));
        const [densityRatio, mach] = standard.getDensityAndMachForAltitude(5000);
        expect(densityRatio).toBeLessThan(standard.densityRatio);
        expect(mach).toBeLessThan(standard.mach.In(Velocity.FPS));
    });

    test("density/mach accessors: fast path near the base altitude and humidity update", () => {
        const atmo = Atmo.icao({ altitude: UNew.Foot(1000) });
        const [dr, m] = atmo.getDensityAndMachForAltitude(1500.0);
        expect(dr).toBeGreaterThan(0);
        expect(dr).toBeLessThanOrEqual(2);
        expect(m).toBeGreaterThan(0);
        expect(atmo.getDensityAndMachForAltitude(1010)).toEqual([atmo.densityRatio, atmo.mach.fps]);
        atmo.humidity = 50;
        expect(atmo.humidity).toBeCloseTo(0.5, 9);
    });

    test("vacuum has no air at any altitude", () => {
        const vac = new Vacuum({ altitude: UNew.Foot(0) });
        const [d, m] = vac.getDensityAndMachForAltitude(5000);
        expect(d).toBe(0);
        expect(m).toBeGreaterThan(0);
    });

    test("density", () => {
        expect(Math.abs(Atmo.calculateAirDensity(20, 1013, 0) - 1.20426)).toBeLessThan(1e-4);
        expect(Math.abs(Atmo.calculateAirDensity(20, 1013, 1) - 1.1937899)).toBeLessThan(1e-4);
    });

    test("altitude_changes", () => {
        /** Increasing altitude should decrease temperature, pressure, air density, and mach 1 speed */
        expect(standard.temperature.In(Temperature.Celsius)).toBeGreaterThan(
            Atmo.standardTemperature(UNew.Foot(5000)).In(Temperature.Celsius)
        );
        expect(standard.pressure.In(Pressure.hPa)).toBeGreaterThan(
            Atmo.standardPressure(UNew.Foot(5000)).In(Pressure.hPa)
        );
        const highAtmo = Atmo.standard({ altitude: UNew.Foot(5000) });
        expect(highAtmo.densityRatio).toBeLessThan(standard.densityRatio);
        expect(highAtmo.mach.fps).toBeLessThan(standard.mach.fps);
    });

    test("vacuum", () => {
        /** Vacuum should have zero density ratio and still have a non-zero mach */
        const vac = new Vacuum({ altitude: UNew.Foot(0) });
        expect(vac.densityRatio).toBe(0);
        expect(vac.mach.fps).toBeGreaterThan(0);
    });

    testWasm.each(methods)(
        "trajectory effects $name",
        async (obj: { method: IntegrationMethod }) => {
            const { method } = obj;
            const check_distance = UNew.Yard(1000);
            const ammo = new Ammo({
                dm: new DragModel({ bc: 0.22, dragTable: DragTables.G7 }),
                mv: UNew.FPS(3000),
            });
            const weapon = new Weapon();
            const atmo = new Atmo({ altitude: 0 }); // Start with standard sea-level atmosphere
            // Set baseline to zero at 1000 yards
            const zero = new Shot({ weapon, ammo, atmo });
            const calc = new Calculator({ method });
            const baseline_trajectory = await calc.fire({
                shot: zero,
                trajectoryRange: check_distance,
                trajectoryStep: check_distance,
            });
            const baseline = baseline_trajectory.getAtDistance(check_distance);

            // Increasing humidity reduces air density which decreases drag
            atmo.humidity = 1.0;
            const tNumid = await calc.fire({
                shot: new Shot({ weapon, ammo, atmo }),
                trajectoryRange: check_distance,
                trajectoryStep: check_distance,
            });
            expect(tNumid.getAtDistance(check_distance).time).toBeLessThan(baseline.time);

            // Increasing temperature reduces air density which decreases drag
            const warm = new Atmo({
                altitude: 0,
                temperature: UNew.Fahrenheit(120),
            });
            const tWarm = await calc.fire({
                shot: new Shot({ weapon, ammo, atmo: warm }),
                trajectoryRange: check_distance,
                trajectoryStep: check_distance,
            });
            expect(tWarm.getAtDistance(check_distance).time).toBeLessThan(baseline.time);

            // Increasing altitude reduces air density which decreases drag
            const high = new Atmo({ altitude: UNew.Foot(5000) }); // simulate increased altitude
            const tHight = await calc.fire({
                shot: new Shot({ weapon, ammo, atmo: high }),
                trajectoryRange: check_distance,
                trajectoryStep: check_distance,
            });
            expect(tHight.getAtDistance(check_distance).time).toBeLessThan(baseline.time);
        }
    );
});
