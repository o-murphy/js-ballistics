/**
 * Zero angle of very close targets: tests/test_zero_close_target.py of py_ballisticcalc master, same inputs and expected
 * numbers, on all six integration methods (Python's "slow on pure-Python engines" skips do not apply: bclibc runs them all).
 *
 * For a target closer than about twice the sight height the zero finder returns a straight-line angle; the bore is
 * `sight_height` BELOW the line of sight at the shooter, so the angle must be positive for a sight above the bore.
 */
import { describe, expect, test } from "@jest/globals";
import { WASM_AVAILABLE } from "./wasmAvailable";
import { methods } from "./integrationMethods";
import { expectApprox } from "./_approx";
import { Ammo, Angular, DragModel, DragTables, SolverRuntimeError, TrajFlag, UNew, Unit, Weapon } from "../src";
import type { DragTable } from "../src";
import { Calculator } from "../src/interface";
import { Shot } from "../src/shot";

const CLOSE_TARGETS_M = [0.05, 0.1, 0.2, 0.4, 0.6, 0.9, 1.0];
const SIGHT_HEIGHTS_M = [0.05, 0.1, 0.5];
const VELOCITIES_MPS = [300.0, 800.0];
// Bullet height above the line of sight at the target, in meters. Gravity and drag over a meter are negligible (< 0.1 mm), so the
// zero shot must be on the line of sight up to the solver tolerance.
const HEIGHT_TOLERANCE_M = 2e-3;

const rad = (a: Angular) => a.In(Unit.Radian);
const deg = (a: Angular) => a.In(Unit.Degree);
const grid = <T extends unknown[][]>(...axes: T): unknown[][] => axes.reduce<unknown[][]>((acc, axis) => acc.flatMap((p) => axis.map((v) => [...p, v])), [[]]);

function makeShot(sightHeightM: number, mvMps: number, dragTable: DragTable = DragTables.G7): Shot {
    return new Shot({
        weapon: new Weapon({ sightHeight: UNew.Meter(sightHeightM), twist: UNew.Inch(11) }),
        ammo: new Ammo({ dm: new DragModel({ bc: 0.243, dragTable }), mv: UNew.MPS(mvMps) }),
    });
}

/** Fire `shot` with `zeroAngle` as its relative angle; the RANGE point at the target (`distanceM` is the slant distance). */
async function fireWithZero(calc: Calculator, shot: Shot, zeroAngle: Angular, distanceM: number) {
    shot.relativeAngle = zeroAngle;
    const horizontalM = distanceM * Math.cos(rad(shot.lookAngle));
    const hit = await calc.fire({ shot, trajectoryRange: UNew.Meter(horizontalM), filterFlags: TrajFlag.RANGE, raiseRangeError: false });
    const point = hit.records[hit.records.length - 1];
    expectApprox(point.slantDistance.In(Unit.Meter), distanceM, { abs: 1e-3 });
    return point;
}

(WASM_AVAILABLE ? describe : describe.skip).each(methods)("zero of close targets $name", ({ method }) => {
    const calc = () => new Calculator({ method });

    test.each(grid(VELOCITIES_MPS, SIGHT_HEIGHTS_M, CLOSE_TARGETS_M) as [number, number, number][])(
        "the close target zero hits the line of sight (%f m/s, sight %f m, distance %f m)",
        async (velocity, sightHeight, distance) => {
            const shot = makeShot(sightHeight, velocity);
            const c = calc();
            const angle = await c.findZeroAngle(shot, UNew.Meter(distance));
            // The bore is below the sight line at the shooter, so it must point up to reach it.
            expect(deg(angle)).toBeGreaterThan(0);
            const point = await fireWithZero(c, shot, angle, distance);
            expectApprox(point.slantHeight.In(Unit.Meter), 0.0, { abs: HEIGHT_TOLERANCE_M });
        }
    );

    test.each(grid([0.1, 0.4, 0.9], [0.1, 0.5]) as [number, number][])(
        "the zero angle is the straight line from the bore (distance %f m, sight %f m)",
        async (distance, sightHeight) => {
            const angle = await calc().findZeroAngle(makeShot(sightHeight, 800.0), UNew.Meter(distance));
            // Straight line from (0, -sight_height) to (distance, 0); gravity/drag over < 1 m shift it by < 0.05 deg.
            expectApprox(deg(angle), (Math.atan2(sightHeight, distance) * 180) / Math.PI, { abs: 0.05 });
        }
    );

    test.each(grid([0.1, 0.5], [0.2, 0.9]) as [number, number][])(
        "find_zero_point agrees in sign and magnitude with find_zero_angle (sight %f m, distance %f m)",
        async (sightHeight, distance) => {
            const shot = makeShot(sightHeight, 800.0);
            const c = calc();
            const angle = await c.findZeroAngle(shot, UNew.Meter(distance));
            let result: [Angular, { slantHeight: { In(u: number): number } }];
            try {
                result = await c.findZeroPoint(shot, UNew.Meter(distance));
            } catch (error) {
                // fast-path zeros integrate nothing, so there is no point to return
                if (!(error instanceof SolverRuntimeError) || error.constructor !== SolverRuntimeError) throw error;
                return; // Python: pytest.skip("zero fast path has no trajectory point")
            }
            const [pointAngle, point] = result;
            expect(deg(pointAngle)).toBeGreaterThan(0);
            expectApprox(deg(pointAngle), deg(angle), { abs: 1e-3 });
            expectApprox(point.slantHeight.In(Unit.Meter), 0.0, { abs: HEIGHT_TOLERANCE_M });
        }
    );

    // -10 and not -20 degrees in Python, to keep the pure-Python engines fast; the same grid here.
    test.each(grid([-10.0, 15.0, 45.0], [0.1, 0.5], [0.2, 0.4, 0.9]) as [number, number, number][])(
        "with a look angle the zero shot reaches the slant line of sight (look %f, sight %f m, distance %f m)",
        async (lookAngle, sightHeight, distance) => {
            const shot = makeShot(sightHeight, 800.0, DragTables.G1);
            shot.lookAngle = UNew.Degree(lookAngle);
            const c = calc();
            const angle = await c.findZeroAngle(shot, UNew.Meter(distance));
            // The bore points above the line of sight (elevation is measured from horizontal; look angle included).
            expect(deg(angle)).toBeGreaterThan(lookAngle);
            const point = await fireWithZero(c, shot, UNew.Radian(rad(angle) - rad(shot.lookAngle)), distance);
            expectApprox(point.slantHeight.In(Unit.Meter), 0.0, { abs: HEIGHT_TOLERANCE_M });
        }
    );

    test.each([0.2, 0.4, 0.9])("a canted rifle has an effective sight height of sight_height*cos(cant) (distance %f m)", async (distance) => {
        // The bore is also offset sideways by `h sin(cant)`: the elevation of the straight line to the target is
        // atan2(h cos(cant), hypot(D, h sin(cant))) at a horizontal look angle (test_cant_exact checks it to 1e-12 and by firing).
        const sightHeight = 0.1;
        const shot = makeShot(sightHeight, 800.0);
        shot.cantAngle = UNew.Degree(30);
        const angle = await calc().findZeroAngle(shot, UNew.Meter(distance));
        const cant = (30 * Math.PI) / 180;
        const expected = (Math.atan2(sightHeight * Math.cos(cant), Math.hypot(distance, sightHeight * Math.sin(cant))) * 180) / Math.PI;
        expectApprox(deg(angle), expected, { abs: 0.05 });
    });
});
