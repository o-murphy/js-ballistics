/**
 * The engine API every method has and its error contract: tests/test_engine_api_conformance.py and
 * tests/test_engine_error_messages.py of py_ballisticcalc master, same shots and expected values, on all six integration methods.
 *
 * `EngineProtocol` (Python) requires `integrate`, `zero_angle`, `zero_point`, `find_zero_angle`, `find_zero_point`, `find_apex`,
 * `find_max_range` and `integrate_raw_at`; the js `Calculator` has them as `fire`, `zeroAngle`, `zeroPoint`, `findZeroAngle`,
 * `findZeroPoint`, `findApex`, `findMaxRange` and `integrateRawAt`.
 *
 * Not ported: `test_engine_is_an_engine_protocol` (a runtime `isinstance` check of a Python Protocol) and the parameter-NAME half of
 * `test_engine_method_signature_is_compatible` (a TypeScript signature has no runtime parameter names: the arity is checked instead);
 * `_skip_tiny` (tiny_bclibc is not a js method).
 */
import { describe, expect, test } from "@jest/globals";
import { WASM_AVAILABLE } from "./wasmAvailable";
import { methods } from "./integrationMethods";
import { expectApprox } from "./_approx";
import { Ammo, DragModel, DragTables, InvalidArgumentError, SolverRuntimeError, UNew, Unit, Weapon } from "../src";
import { Calculator } from "../src/interface";
import { Shot } from "../src/shot";

/** `_shot` of test_engine_api_conformance.py (relative angle set last, as there) */
function makeShot(relativeAngleDeg?: number, lookAngleDeg?: number, cantAngleDeg?: number, muzzleMps = 800.0): Shot {
    const shot = new Shot({
        weapon: new Weapon({ sightHeight: UNew.Meter(0.1), twist: UNew.Inch(11) }),
        ammo: new Ammo({ dm: new DragModel({ bc: 0.243, dragTable: DragTables.G7 }), mv: UNew.MPS(muzzleMps) }),
    });
    if (lookAngleDeg !== undefined) shot.lookAngle = UNew.Degree(lookAngleDeg);
    if (cantAngleDeg !== undefined) shot.cantAngle = UNew.Degree(cantAngleDeg);
    if (relativeAngleDeg !== undefined) shot.relativeAngle = UNew.Degree(relativeAngleDeg);
    return shot;
}

/** Python name -> [js name, leading required parameters] */
const REQUIRED: Record<string, [keyof Calculator, number]> = {
    integrate: ["fire", 1], // one options object
    zero_angle: ["zeroAngle", 2],
    zero_point: ["zeroPoint", 2],
    find_zero_angle: ["findZeroAngle", 2], // lofted is optional
    find_zero_point: ["findZeroPoint", 2],
    find_apex: ["findApex", 1],
    find_max_range: ["findMaxRange", 1], // angle_bracket_deg is optional
    integrate_raw_at: ["integrateRawAt", 3],
};

const nan = Number.NaN;
const inf = Number.POSITIVE_INFINITY;

(WASM_AVAILABLE ? describe : describe.skip).each(methods)("engine API conformance $name", ({ method }) => {
    const calc = () => new Calculator({ method });

    test.each(Object.keys(REQUIRED))("the engine has the method and its leading parameters (%s)", (name) => {
        const [jsName, required] = REQUIRED[name];
        const fn = calc()[jsName] as unknown as (...args: unknown[]) => unknown;
        expect(typeof fn).toBe("function");
        // `length` counts the parameters before the first optional one
        expect(fn.length).toBeGreaterThanOrEqual(required);
        expect(fn.length).toBeLessThanOrEqual(required + 0);
    });

    test("find_apex of a lofted shot: a positive time and height, and the point is above the muzzle", async () => {
        const apex = await calc().findApex(makeShot(3.0));
        expect(apex.time).toBeGreaterThan(0);
        expect(apex.height.In(Unit.Foot)).toBeGreaterThan(0);
        expect(apex.distance.In(Unit.Foot)).toBeGreaterThan(0);
    });

    test.each([["flat", 0.0], ["downward", -1.0]] as const)("find_apex needs a positive barrel elevation: ValueError on every engine (%s)", async (_id, elevation) => {
        await expect(calc().findApex(makeShot(elevation))).rejects.toThrow(/elevation/);
        await expect(calc().findApex(makeShot(elevation))).rejects.toThrow(InvalidArgumentError);
    });

    test.each([["degenerate", [0.0, 0.0]], ["below_horizon", [-5.0, -1.0]]] as const)("find_max_range without a crossing does not raise: 0 ft (%s)", async (_id, bracket) => {
        const [maxRange] = await calc().findMaxRange(makeShot(), bracket);
        expect(maxRange.In(Unit.Foot)).toBe(0.0);
    });

    test("find_max_range of a reversed bracket (30, 10) is the range at its middle, 20 degrees", async () => {
        // The value is that of the Cython engines for this shot (13685.77 ft).
        const [maxRange, angle] = await calc().findMaxRange(makeShot(), [30.0, 10.0]);
        expectApprox(maxRange.In(Unit.Foot), 13685.77, { rel: 1e-3 });
        expectApprox(angle.In(Unit.Degree), 20.0, { abs: 1e-6 });
    });

    const NON_FINITE: [string, [number, number]][] = [
        ["nan_low", [nan, 90.0]],
        ["nan_high", [0.0, nan]],
        ["nan_both", [nan, nan]],
        ["inf_high", [0.0, inf]],
        ["inf_low", [-inf, 90.0]],
        ["inf_both", [-inf, inf]],
        ["inf_inf", [inf, inf]],
        ["ninf_ninf", [-inf, -inf]],
        ["inf_low_0", [inf, 0.0]],
        ["ninf_high", [0.0, -inf]],
    ];

    test.each(NON_FINITE)("a NaN or infinite bound raises SolverRuntimeError (a level shot without a cant): %s", async (_id, bracket) => {
        await expect(calc().findMaxRange(makeShot(), bracket)).rejects.toThrow(SolverRuntimeError);
    });

    test.each(
        NON_FINITE.filter(([id]) => ["nan_low", "nan_high", "inf_high", "inf_low", "nan_both"].includes(id)).flatMap(([id, bracket]) =>
            ([["level_cant", 0.0, 30.0], ["downhill", -10.0, 0.0], ["downhill_cant", -10.0, 30.0], ["uphill_cant", 10.0, 30.0]] as const).map(
                ([lid, look, cant]) => [`${id} ${lid}`, bracket, look, cant] as const
            )
        )
    )("a NaN or infinite bound raises at every look angle and cant (%s)", async (_id, bracket, lookDeg, cantDeg) => {
        // (the Cython engines used to return 0 ft for a downhill look angle and, with a cant, to clamp the bound, swallowing a NaN)
        await expect(calc().findMaxRange(makeShot(undefined, lookDeg, cantDeg), bracket)).rejects.toThrow(SolverRuntimeError);
    });

    test.each([["degenerate", [0.0, 0.0]], ["below_horizon", [-5.0, -1.0]]] as const)(
        "the finite brackets without a crossing still return 0 ft with a cant (%s)",
        async (_id, bracket) => {
            const [maxRange] = await calc().findMaxRange(makeShot(undefined, 0.0, 30.0), bracket);
            expect(maxRange.In(Unit.Foot)).toBe(0.0);
        }
    );

    // region test_engine_error_messages.py: the text of the errors is the Python text, without the core's decoration

    test.each([["zero", 0.0], ["negative", -1.0]] as const)("find_apex with a barrel elevation <= 0: ValueError, text without the C++ 'Value error (...)' decoration (%s)", async (_id, elevation) => {
        const error = await calc().findApex(makeShot(elevation)).then(() => undefined, (e: unknown) => e);
        expect(error).toBeInstanceOf(InvalidArgumentError);
        expect((error as Error).message).toBe("Barrel elevation must be greater than 0 to find apex.");
    });

    test("a shot that has no apex to flag: no 'Runtime error (...)' decoration in the SolverRuntimeError text", async () => {
        // The Python engines flag an apex (or return one at the muzzle) for this shot; the C++ core may report that none was flagged.
        // Whichever it is, the text must be the Python one.
        const error = await calc().findApex(makeShot(1.0, undefined, undefined, 0.5)).then(() => undefined, (e: unknown) => e as Error);
        expect(error?.constructor ?? SolverRuntimeError).toBe(SolverRuntimeError);
        expect(error?.message ?? "No apex flagged in trajectory data").toBe("No apex flagged in trajectory data");
    });

    // endregion
});
