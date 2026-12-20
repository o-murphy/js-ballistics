/**
 * Engine configuration of `Calculator`: the tolerances of the adaptive methods (`relativeTolerance`, `absoluteTolerance`,
 * `getStepStats`, `getCalcStep`), and the validation of the config (gravity, time step, tolerances) with the errors and messages
 * of py_ballisticcalc (tests/test_cashkarp.py, test_dormand_prince.py, test_tsitouras.py; the gravity check is the one of
 * bclibc's tests/test_gravity_validation.cpp, the step check the one of `_calc_step` of py_ballisticcalc_ctypes).
 */
import { describe, expect, test } from "@jest/globals";
import { WASM_AVAILABLE } from "./wasmAvailable";
import { methods } from "./integrationMethods";
import { Ammo, Atmo, DragModel, DragTables, IntegrationMethod, InvalidArgumentError, SolverRuntimeError, TrajFlag, UNew, Unit, Velocity, Weapon } from "../src";
import { Calculator } from "../src/interface";
import { Shot } from "../src/shot";

/** `_shot()` of the tolerance tests of the Python spec. */
const shot = () =>
    new Shot({
        ammo: new Ammo({ dm: new DragModel({ bc: 0.22, dragTable: DragTables.G7 }), mv: UNew.MPS(800) }),
        weapon: new Weapon({ zeroElevation: UNew.MOA(3) }),
        atmo: Atmo.icao(),
    });

const integrate = (calc: Calculator) =>
    calc.fire({ shot: shot(), trajectoryRange: UNew.Meter(2000), trajectoryStep: UNew.Meter(100), filterFlags: TrajFlag.ALL, denseOutput: true });

const ADAPTIVE = methods.filter((m) => [IntegrationMethod.CASH_KARP, IntegrationMethod.DOPRI, IntegrationMethod.TSITOURAS].includes(m.method));
const FIXED = methods.filter((m) => !ADAPTIVE.includes(m));

(WASM_AVAILABLE ? describe : describe.skip)("tolerances of the adaptive methods", () => {
    describe.each(ADAPTIVE)("$name", ({ method }) => {
        test("public API: defaults and round trip", () => {
            const calc = new Calculator({ method, config: { relativeTolerance: 1e-7, absoluteTolerance: 1e-5 } });
            expect(calc.relativeTolerance).toBe(1e-7);
            expect(calc.absoluteTolerance).toBe(1e-5);
            expect(calc.getStepStats()).toEqual([0, 0]);
            const defaults = new Calculator({ method });
            expect(defaults.relativeTolerance).toBe(1e-6);
            expect(defaults.absoluteTolerance).toBe(1e-6);
            defaults.relativeTolerance = 1e-9;
            defaults.absoluteTolerance = 0; // non-negative: 0 is valid
            expect(defaults.relativeTolerance).toBe(1e-9);
            expect(defaults.absoluteTolerance).toBe(0);
            expect(defaults.config.relativeTolerance).toBe(1e-9); // they are the config's
        });

        test.each([
            ["relativeTolerance", 0],
            ["relativeTolerance", NaN],
            ["relativeTolerance", -1],
            ["relativeTolerance", Infinity],
            ["absoluteTolerance", -1],
            ["absoluteTolerance", Infinity],
            ["absoluteTolerance", NaN],
        ] as const)("invalid %s=%f is an InvalidArgumentError, in the constructor and in the setter", (key, value) => {
            const text = key === "relativeTolerance" ? "relative_tolerance must be finite and positive" : "absolute_tolerance must be finite and non-negative";
            expect(() => new Calculator({ method, config: { [key]: value } })).toThrow(InvalidArgumentError);
            expect(() => new Calculator({ method, config: { [key]: value } })).toThrow(text);
            const calc = new Calculator({ method });
            expect(() => {
                calc[key] = value;
            }).toThrow(text);
            expect(calc[key]).toBe(1e-6); // a rejected value is not stored
        });

        test("an invalid tolerance set in the config afterwards is the same error at the first call", async () => {
            const calc = new Calculator({ method });
            calc.config.relativeTolerance = 0;
            await expect(integrate(calc)).rejects.toThrow("relative_tolerance must be finite and positive");
            calc.config.relativeTolerance = 1e-6;
            calc.config.absoluteTolerance = -1;
            await expect(integrate(calc)).rejects.toThrow("absolute_tolerance must be finite and non-negative");
        });

        test("tighter relative tolerance needs more accepted steps; the table has the same rows", async () => {
            const loose = new Calculator({ method, config: { relativeTolerance: 1e-5 } });
            const tight = new Calculator({ method, config: { relativeTolerance: 1e-8 } });
            const looseResult = await integrate(loose);
            const tightResult = await integrate(tight);
            const [looseAccepted] = loose.getStepStats();
            const [tightAccepted] = tight.getStepStats();
            expect(loose.relativeTolerance).toBe(1e-5);
            expect(tight.relativeTolerance).toBe(1e-8);
            expect(tightAccepted).toBeGreaterThan(looseAccepted);
            // adaptive internal spacing does not alter the scheduled table
            expect(tightResult.samples.length).toBe(looseResult.samples.length);
            expect(looseResult.samples.length).toBe(21);
        });

        test("one scalar absolute tolerance for all components: tighter needs more accepted steps", async () => {
            const loose = new Calculator({ method, config: { relativeTolerance: 1e-12, absoluteTolerance: 1e-2 } });
            const tight = new Calculator({ method, config: { relativeTolerance: 1e-12, absoluteTolerance: 1e-6 } });
            await integrate(loose);
            await integrate(tight);
            expect(loose.absoluteTolerance).toBe(1e-2);
            expect(tight.absoluteTolerance).toBe(1e-6);
            expect(tight.getStepStats()[0]).toBeGreaterThan(loose.getStepStats()[0]);
        });

        test("the tolerances are those of every operation, not only of fire", async () => {
            const make = (rtol: number) => new Calculator({ method, config: { stepMultiplier: 20, relativeTolerance: rtol, absoluteTolerance: rtol } });
            const s = shot();
            const a = (await make(1e-2).zeroAngle(s, UNew.Meter(600))).In(Unit.Radian);
            const b = (await make(1e-9).zeroAngle(s, UNew.Meter(600))).In(Unit.Radian);
            expect(a).not.toBe(b);
        });

        test("the per-call tolerances of fire are checked with the same messages", async () => {
            const calc = new Calculator({ method });
            await expect(calc.fire({ shot: shot(), trajectoryRange: 500, relativeTolerance: 0 })).rejects.toThrow("relative_tolerance must be finite and positive");
            await expect(calc.fire({ shot: shot(), trajectoryRange: 500, absoluteTolerance: -1 })).rejects.toThrow("absolute_tolerance must be finite and non-negative");
        });

        test("the step stats are those of the last fire, accepted steps and rejected steps", async () => {
            const calc = new Calculator({ method });
            await integrate(calc);
            const [accepted, rejected] = calc.getStepStats();
            expect(accepted).toBeGreaterThan(0);
            expect(rejected).toBeGreaterThanOrEqual(0);
            expect(calc.integrationStepCount).toBe(accepted);
        });
    });

    describe.each(FIXED)("$name", ({ method }) => {
        test("the step count of a fixed-step method is its steps, none rejected", async () => {
            const calc = new Calculator({ method, config: { stepMultiplier: 5 } });
            expect(calc.getStepStats()).toEqual([0, 0]);
            await integrate(calc);
            const [steps, rejected] = calc.getStepStats();
            expect(steps).toBeGreaterThan(0);
            expect(rejected).toBe(0);
            expect(calc.integrationStepCount).toBe(steps);
        });

        test("tolerances are not used by a fixed-step method: no check, no effect", async () => {
            const plain = new Calculator({ method, config: { stepMultiplier: 5 } });
            const odd = new Calculator({ method, config: { stepMultiplier: 5, relativeTolerance: 0, absoluteTolerance: -1 } });
            const a = await integrate(plain);
            const b = await integrate(odd);
            expect(b.samples.at(-1)!.velocity.In(Velocity.FPS)).toBe(a.samples.at(-1)!.velocity.In(Velocity.FPS));
        });
    });

    test("getCalcStep is the base step of the method times stepMultiplier (DEFAULT_TIME_STEP of the Python engines)", () => {
        const base: Record<string, number> = { RK4: 0.0025, EULER: 0.5, VELOCITY_VERLET: 0.001, CASH_KARP: 0.0025, DOPRI: 0.0025, TSITOURAS: 0.0025 };
        for (const { name, method } of methods) {
            expect(new Calculator({ method }).getCalcStep()).toBe(base[name]);
            expect(new Calculator({ method, config: { stepMultiplier: 4 } }).getCalcStep()).toBe(base[name] * 4);
        }
    });
});

// region config validation

const BAD_GRAVITY = [0, -0, 9.80665, 9.80665 / 0.3048, NaN, Infinity, -Infinity];
const GRAVITY_MESSAGE =
    "gravity_constant must be negative and finite, in ft/s^2 with the y axis up, e.g. -32.17404855643044; got zero, a positive value, NaN or infinity.";

/** Every entry of the engine that takes a shot (the four classes of test_gravity_validation.cpp, and the others). */
const operations: [string, (c: Calculator) => Promise<unknown>][] = [
    ["fire", (c) => c.fire({ shot: shot(), trajectoryRange: UNew.Meter(300), trajectoryStep: UNew.Meter(100) })],
    ["barrelElevationForTarget", (c) => c.barrelElevationForTarget(shot(), UNew.Meter(300))],
    ["zeroAngle", (c) => c.zeroAngle(shot(), UNew.Meter(300))],
    ["zeroPoint", (c) => c.zeroPoint(shot(), UNew.Meter(300))],
    ["aim", (c) => c.aim(shot(), UNew.Meter(300))],
    ["findZeroAngle", (c) => c.findZeroAngle(shot(), UNew.Meter(300))],
    ["findZeroAngle lofted", (c) => c.findZeroAngle(shot(), UNew.Meter(300), true)],
    ["findZeroPoint", (c) => c.findZeroPoint(shot(), UNew.Meter(300))],
    ["findMaxRange", (c) => c.findMaxRange(shot())],
    ["findApex", (c) => { const s = shot(); s.relativeAngle = UNew.Degree(1); return c.findApex(s); }],
    ["integrateRawAt", (c) => c.integrateRawAt(shot(), "time", 0.2)],
];

(WASM_AVAILABLE ? describe : describe.skip).each(methods)("config validation $name", ({ method }) => {
    describe("gravity (test_gravity_validation)", () => {
        test.each(operations)("%s: a gravity that is not finite and negative is an InvalidArgumentError", async (_name, run) => {
            for (const g of BAD_GRAVITY) {
                const calc = new Calculator({ method, config: { gravityConstant: g } });
                let caught: unknown;
                try {
                    await run(calc);
                } catch (e) {
                    caught = e;
                }
                expect(caught).toBeInstanceOf(InvalidArgumentError);
                expect((caught as Error).message).toBe(GRAVITY_MESSAGE);
            }
        });

        test("Earth and the Moon work, the lower gravity gives the longer flight", async () => {
            const apexX: number[] = [];
            for (const g of [-9.80665 / 0.3048, -1.62 / 0.3048]) {
                const calc = new Calculator({ method, config: { gravityConstant: g, minimumVelocity: 0 } });
                const s = shot();
                s.relativeAngle = UNew.Degree(1);
                apexX.push((await calc.findApex(s)).distance.In(Unit.Foot));
                for (const [, run] of operations) await run(calc);
            }
            expect(apexX[1]).toBeGreaterThan(1.5 * apexX[0]);
        });
    });

    describe("time step (the step multiplier)", () => {
        test.each([0, -1, -0.5])("stepMultiplier %f is a ValueError that names the step", async (m) => {
            const calc = new Calculator({ method, config: { stepMultiplier: m } });
            for (const [, run] of operations) {
                await expect(run(calc)).rejects.toThrow(InvalidArgumentError);
                await expect(run(calc)).rejects.toThrow(/^DEFAULT_TIME_STEP \(times cStepMultiplier\) must be positive, got -?[0-9.e-]+$/);
            }
        });

        test("stepMultiplier NaN is the error of a non-finite integration", async () => {
            const calc = new Calculator({ method, config: { stepMultiplier: NaN } });
            await expect(integrate(calc)).rejects.toThrow(SolverRuntimeError);
            await expect(integrate(calc)).rejects.toThrow(
                "Non-finite integration state (NaN or Inf in position or velocity): check the shot, atmosphere and configuration inputs"
            );
        });

        test("the message shows the step as Python prints a float", async () => {
            const base = { RK4: 0.0025, EULER: 0.5, VELOCITY_VERLET: 0.001, CASH_KARP: 0.0025, DOPRI: 0.0025, TSITOURAS: 0.0025 } as const;
            const name = methods.find((m) => m.method === method)!.name as keyof typeof base;
            const calc = new Calculator({ method, config: { stepMultiplier: -1 } });
            await expect(integrate(calc)).rejects.toThrow(`got ${-base[name]}`);
        });
    });
});

// endregion
