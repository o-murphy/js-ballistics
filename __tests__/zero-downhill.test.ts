/**
 * Zero angle (Ridder path) and maximum range of a shot with a DOWNHILL look angle: tests/test_zero_downhill.py and
 * tests/zero_downhill_guard.py of py_ballisticcalc master, same inputs and expected numbers, on all six integration methods.
 *
 * A zero is correct when the shot fired with it crosses the line of sight at the target; the maximum range is correct when no
 * probe shot crosses the line of sight farther out. The last test is the regression guard: the values recorded per native engine
 * (the Cython ones of `zero_downhill_guard.py`).
 *
 * Not ported: `test_guard_names_every_native_engine` (reads the Cython source `engines.pyx`) and `test_first_zero_down_standalone`
 * (the private `_first_zero_down` of the pure-Python RK4 engine).
 */
import { describe, expect, test } from "@jest/globals";
import { WASM_AVAILABLE } from "./wasmAvailable";
import { methods } from "./integrationMethods";
import { expectApprox } from "./_approx";
import { runWithTimeBound } from "./_timeBound";
import { Ammo, Angular, DragModel, DragTables, IntegrationMethod, OutOfRangeError, TrajFlag, UNew, Unit, Weapon } from "../src";
import type { DragTable } from "../src";
import { Calculator } from "../src/interface";
import { Shot } from "../src/shot";

const LOOK_ANGLES_DEG = [-5.0, -10.0, -20.0, -30.0, -45.0];
const TARGETS_M = [0.5, 0.9, 2.0, 5.0, 10.0, 50.0, 300.0];
const SIGHT_HEIGHTS_M = [0.1, 0.5];
const VELOCITIES_MPS = [300.0, 800.0];
const HEIGHT_TOLERANCE_M = 2e-3; // height above the line of sight at the target

const rad = (a: Angular) => a.In(Unit.Radian);
const deg = (a: Angular) => a.In(Unit.Degree);
const grid = (...axes: number[][]): number[][] => axes.reduce<number[][]>((acc, axis) => acc.flatMap((p) => axis.map((v) => [...p, v])), [[]]);

export function makeShot(sightHeightM: number, mvMps: number, lookAngleDeg: number, dragTable: DragTable = DragTables.G7): Shot {
    return new Shot({
        weapon: new Weapon({ sightHeight: UNew.Meter(sightHeightM), twist: UNew.Inch(11) }),
        ammo: new Ammo({ dm: new DragModel({ bc: 0.243, dragTable }), mv: UNew.MPS(mvMps) }),
        lookAngle: UNew.Degree(lookAngleDeg),
    });
}

/** Height of the shot fired at `zeroAngle` (barrel elevation from horizontal) above the line of sight at the slant distance `distanceM`. */
async function missM(calc: Calculator, shot: Shot, zeroAngle: Angular, distanceM: number): Promise<number> {
    shot.relativeAngle = UNew.Radian(rad(zeroAngle) - rad(shot.lookAngle));
    const horizontalM = distanceM * Math.cos(rad(shot.lookAngle));
    const hit = await calc.fire({ shot, trajectoryRange: UNew.Meter(horizontalM), filterFlags: TrajFlag.RANGE, raiseRangeError: false });
    const point = hit.records[hit.records.length - 1];
    expectApprox(point.slantDistance.In(Unit.Meter), distanceM, { abs: 1e-3 });
    return point.slantHeight.In(Unit.Meter);
}

const LIFTED = { maximumDrop: -40000.0, minimumAltitude: -40000.0 };

(WASM_AVAILABLE ? describe : describe.skip).each(methods)("downhill zero and max range $name", ({ method, name }) => {
    test.each(grid(VELOCITIES_MPS, SIGHT_HEIGHTS_M, TARGETS_M, LOOK_ANGLES_DEG))(
        "find_zero_angle (the Ridder search) of a downhill shot finds a zero that hits (%f m/s, sight %f m, %f m, look %f)",
        async (velocity, sightHeight, distance, lookAngle) => {
            const shot = makeShot(sightHeight, velocity, lookAngle);
            const calc = new Calculator({ method });
            const angle = await calc.findZeroAngle(shot, UNew.Meter(distance));
            expectApprox(await missM(calc, shot, angle, distance), 0.0, { abs: HEIGHT_TOLERANCE_M });
        }
    );

    test.each(grid([-10.0, -30.0], [2.0, 50.0]))("find_zero_point (Ridder) and zero_angle (Newton first) of a downhill shot agree and hit (look %f, %f m)", async (lookAngle, distance) => {
        const shot = makeShot(0.1, 800.0, lookAngle, DragTables.G1);
        const calc = new Calculator({ method });
        const newton = await calc.zeroAngle(shot, UNew.Meter(distance));
        expectApprox(await missM(calc, shot, newton, distance), 0.0, { abs: HEIGHT_TOLERANCE_M });
        const [pointAngle, point] = await calc.findZeroPoint(shot, UNew.Meter(distance));
        expectApprox(point.slantHeight.In(Unit.Meter), 0.0, { abs: HEIGHT_TOLERANCE_M });
        expectApprox(deg(pointAngle), deg(newton), { abs: 0.01 });
    });

    test.each([-5.0, -20.0, -45.0])("the maximum range of a downhill shot is not a few feet: no probe crosses the line of sight farther out (look %f)", async (lookAngle) => {
        const shot = makeShot(0.1, 800.0, lookAngle);
        // Probes run with the early-termination limits lifted far enough that nothing cuts them short before they cross the line
        // of sight (40000 ft below the muzzle: the crossing of a 25 degree shot is at most 18000 ft down).
        const probeCalc = new Calculator({ method, config: LIFTED });
        const calc = new Calculator({ method });
        const [maxRange, angleAtMax] = await calc.findMaxRange(shot);

        let probeMaxM = 0.0;
        for (const elevationDeg of [20.0, 25.0, 30.0]) {
            shot.relativeAngle = UNew.Radian(rad(UNew.Degree(elevationDeg)) - rad(shot.lookAngle));
            const result = await probeCalc.fire({ shot, trajectoryRange: UNew.Meter(40000), filterFlags: TrajFlag.ZERO_DOWN, raiseRangeError: false });
            const crossings = result.records.filter((p) => p.flag & TrajFlag.ZERO_DOWN);
            expect(crossings.length).toBeGreaterThan(0); // the probe came back down through the line of sight
            probeMaxM = Math.max(probeMaxM, crossings[0].slantDistance.In(Unit.Meter));
        }
        const gotM = maxRange.In(Unit.Meter);
        expect(gotM).toBeGreaterThanOrEqual(probeMaxM * (1 - 1e-3));
        expect(gotM).toBeLessThanOrEqual(probeMaxM * 1.05);
        expect(deg(angleAtMax)).toBeGreaterThan(1.0);
        expect(deg(angleAtMax)).toBeLessThan(89.0);
    });

    test("a target beyond the (now real) maximum range raises OutOfRangeError that reports it", async () => {
        const shot = makeShot(0.1, 300.0, -20.0);
        const calc = new Calculator({ method });
        const [maxRange] = await calc.findMaxRange(shot);
        expect(maxRange.In(Unit.Meter)).toBeGreaterThan(1000.0);
        const error = await calc.findZeroAngle(shot, UNew.Meter(2.0 * maxRange.In(Unit.Meter))).then(() => undefined, (e: unknown) => e);
        expect(error).toBeInstanceOf(OutOfRangeError);
        expectApprox((error as OutOfRangeError).maxRange.In(Unit.Meter), maxRange.In(Unit.Meter), { rel: 1e-6 });
    });

    test("a shot launched a hair above a slightly downhill line of sight cannot rise by its sight height: no crossing, the search ends", async () => {
        const shot = makeShot(0.1, 800.0, -0.001);
        const calc = new Calculator({ method });
        const start = performance.now();
        const [maxRange] = await runWithTimeBound(60, () => calc.findMaxRange(shot, [0.0, 0.0001]));
        expect((performance.now() - start) / 1000).toBeLessThan(30);
        expect(maxRange.In(Unit.Foot)).toBe(0.0);
    });

    test("a bracket that includes elevations at or below the look angle (-90..90) finds the same maximum as (0, 90)", async () => {
        const shot = makeShot(0.1, 800.0, -20.0);
        const calc = new Calculator({ method });
        const [wide] = await runWithTimeBound(60, () => calc.findMaxRange(shot, [-90.0, 90.0]));
        const [narrow] = await calc.findMaxRange(shot, [0.0, 90.0]);
        expectApprox(wide.In(Unit.Foot), narrow.In(Unit.Foot), { rel: 1e-3 });
    });

    test.each(["zero_angle", "find_zero_angle"] as const)(
        "a long downhill zero (1500 m at -30 degrees) with the default limits (%s)",
        async (entry) => {
            // The target is 750 m below the muzzle: the drop and altitude limits are widened to the required drop; with the default
            // limits the Python Newton search used to stop short and answer -23.5 deg instead of -28.3 deg.
            const shot = makeShot(0.1, 800.0, -30.0);
            const calc = new Calculator({ method });
            const angle = entry === "zero_angle" ? await calc.zeroAngle(shot, UNew.Meter(1500.0)) : await calc.findZeroAngle(shot, UNew.Meter(1500.0));
            // (fired with the limits lifted: at the default altitude limit of -1500 ft the shot itself stops short of 1500 m)
            expectApprox(await missM(new Calculator({ method, config: LIFTED }), shot, angle, 1500.0), 0.0, { abs: HEIGHT_TOLERANCE_M });
        }
    );

    // region regression guard: values recorded before the downhill fix (Cython engines of zero_downhill_guard.py)

    test(`the results that did not depend on the defect are unchanged (${name})`, async () => {
        const recorded = GUARD[method];
        const calc = new Calculator({ method });
        const maxRanges = new Map<number, [number, number]>(); // one search per look angle serves both the range and its angle
        for (const [kind, lookAngle, distance, value] of recorded) {
            let got: number;
            if (kind === "max_range_m" || kind === "max_angle_deg") {
                if (!maxRanges.has(lookAngle)) {
                    const [r, a] = await calc.findMaxRange(makeShot(0.1, 800.0, lookAngle));
                    maxRanges.set(lookAngle, [r.In(Unit.Meter), deg(a)]);
                }
                got = maxRanges.get(lookAngle)![kind === "max_range_m" ? 0 : 1];
            } else if (kind === "ridder_deg") {
                got = deg(await calc.findZeroAngle(makeShot(0.1, 800.0, lookAngle), UNew.Meter(distance)));
            } else {
                got = deg(await calc.zeroAngle(makeShot(0.1, 800.0, lookAngle), UNew.Meter(distance)));
            }
            // The optimum of the max-range search is flat: the angle that gives the range moves with the CPU/build, so the max-range
            // ANGLE is compared with an absolute 0.05 deg (do not re-pin it to one machine's value); everything else to 1e-9.
            if (kind === "max_angle_deg") expectApprox(got, value, { abs: 0.05 }, `${kind} ${lookAngle}`);
            else expectApprox(got, value, { rel: 1e-9, abs: 1e-9 }, `${kind} ${lookAngle} ${distance}`);
        }
    });

    // endregion
});

type Guard = [kind: string, lookAngle: number, distance: number, value: number][];

/** `GUARD` of tests/zero_downhill_guard.py for the Cython engines: (kind, look angle deg, distance m) -> value. */
const GUARD: Record<number, Guard> = {
    [IntegrationMethod.DOPRI]: [
        ["max_range_m", 0.0, 0, 4656.885693440024],
        ["max_angle_deg", 0.0, 0, 36.377329001593964],
        ["max_range_m", 10.0, 0, 4318.483128715813],
        ["max_angle_deg", 10.0, 0, 41.2211560744865],
        ["ridder_deg", 0.0, 300, 0.17482864652526423],
        ["ridder_deg", 10.0, 100, 10.102022077712133],
        ["newton_deg", -20.0, 50, -19.871074928050394],
        ["newton_deg", -10.0, 2, -7.155509241997098],
    ],
    [IntegrationMethod.EULER]: [
        ["max_range_m", 0.0, 0, 4656.258672337605],
        ["max_angle_deg", 0.0, 0, 36.37758229190546],
        ["max_range_m", 10.0, 0, 4317.877196757197],
        ["max_angle_deg", 10.0, 0, 41.22207248744255],
        ["ridder_deg", 0.0, 300, 0.17493917094245048],
        ["ridder_deg", 10.0, 100, 10.102099184198808],
        ["newton_deg", -20.0, 50, -19.871004791930392],
        ["newton_deg", -10.0, 2, -7.1554427834804155],
    ],
    [IntegrationMethod.RK4]: [
        ["max_range_m", 0.0, 0, 4656.621130747082],
        ["max_angle_deg", 0.0, 0, 36.3765093369279],
        ["max_range_m", 10.0, 0, 4318.224907194429],
        ["max_angle_deg", 10.0, 0, 41.220999532464994],
        ["ridder_deg", 0.0, 300, 0.1748199154695993],
        ["ridder_deg", 10.0, 100, 10.10202102608262],
        ["newton_deg", -20.0, 50, -19.871073076017932],
        ["newton_deg", -10.0, 2, -7.155509242154166],
    ],
    [IntegrationMethod.CASH_KARP]: [
        ["max_range_m", 0.0, 0, 4656.893879400151],
        ["max_angle_deg", 0.0, 0, 36.377202356438204],
        ["max_range_m", 10.0, 0, 4318.497714892254],
        ["max_angle_deg", 10.0, 0, 41.22172244884107],
        ["ridder_deg", 0.0, 300, 0.17482823297865432],
        ["ridder_deg", 10.0, 100, 10.102021683712705],
        ["newton_deg", -20.0, 50, -19.871072938845646],
        ["newton_deg", -10.0, 2, -7.1555092419963096],
    ],
    [IntegrationMethod.TSITOURAS]: [
        ["max_range_m", 0.0, 0, 4656.880258287699],
        ["max_angle_deg", 0.0, 0, 36.37875199517301],
        ["max_range_m", 10.0, 0, 4318.514783590079],
        ["max_angle_deg", 10.0, 0, 41.21724419004346],
        ["ridder_deg", 0.0, 300, 0.17482824315742165],
        ["ridder_deg", 10.0, 100, 10.102021980934522],
        ["newton_deg", -20.0, 50, -19.871075347491463],
        ["newton_deg", -10.0, 2, -7.15550924199664],
    ],
    [IntegrationMethod.VELOCITY_VERLET]: [
        ["max_range_m", 0.0, 0, 4656.850763527017],
        ["max_angle_deg", 0.0, 0, 36.376967543405925],
        ["max_range_m", 10.0, 0, 4318.446840592756],
        ["max_angle_deg", 10.0, 0, 41.22143926166377],
        ["ridder_deg", 0.0, 300, 0.17482930649740874],
        ["ridder_deg", 10.0, 100, 10.102021985825528],
        ["newton_deg", -20.0, 50, -19.871072805019203],
        ["newton_deg", -10.0, 2, -7.155509169451699],
    ],
};
