/**
 * `integrateRawAt`: integrate until a key reaches a value and return the raw point: tests/test_integrate_raw_at.py of
 * py_ballisticcalc master, same shot, keys, targets and tolerances, on all six integration methods.
 *
 * The convention (bclibc C8b): the crossing is located on the cubic Hermite of the first accepted step whose end values bracket the
 * target. The reference of these tests is an independent search over the dense steps of the method's own trajectory (the Hermite of
 * `TrajectoryStep` is re-implemented below).
 *
 * Not ported: the SciPy tests (`test_scipy_*`: there is no SciPy engine) and `test_cython_matches_python_engine` (compares a Cython
 * engine with its pure-Python counterpart: one implementation here); `tiny_bclibc` skips (not a js method).
 */
import { describe, expect, test } from "@jest/globals";
import { WASM_AVAILABLE } from "./wasmAvailable";
import { methods } from "./integrationMethods";
import { expectApprox } from "./_approx";
import { Ammo, Angular, DragModel, DragTables, InterceptionError, InvalidArgumentError, UNew, Unit, Weapon, Wind } from "../src";
import type { BaseTrajData, TrajectoryData } from "../src";
import { Calculator } from "../src/interface";
import { Shot } from "../src/shot";

type Raw = Pick<BaseTrajData, "time" | "mach" | "position" | "velocity">;
const KEYS = ["time", "mach", "position.x", "position.y", "position.z", "velocity.x", "velocity.y", "velocity.z"] as const;
type Key = (typeof KEYS)[number];

/** `RAW_KEY_GETTERS` */
const GET: Record<Key, (d: Raw) => number> = {
    time: (d) => d.time,
    mach: (d) => d.mach,
    "position.x": (d) => d.position.x,
    "position.y": (d) => d.position.y,
    "position.z": (d) => d.position.z,
    "velocity.x": (d) => d.velocity.x,
    "velocity.y": (d) => d.velocity.y,
    "velocity.z": (d) => d.velocity.z,
};

/** A 175 gr .308 G7 at 800 m/s with a 5 m/s cross wind (so that position.z and velocity.z are not constant). */
function makeShot(angleDeg = 3.0): Shot {
    const dm = new DragModel({ bc: 0.31, dragTable: DragTables.G7, weight: UNew.Grain(175), diameter: UNew.Inch(0.308), length: UNew.Inch(1.24) });
    return new Shot({
        weapon: new Weapon({ sightHeight: UNew.Meter(0.05) }),
        ammo: new Ammo({ dm, mv: UNew.MPS(800) }),
        relativeAngle: UNew.Degree(angleDeg),
        winds: [new Wind({ velocity: UNew.MPS(5), directionFrom: UNew.Degree(90) })],
    });
}

/** (time, x, y, z, vx, vy, vz, mach) of a raw point. */
const rawTuple = (d: Raw) => [d.time, d.position.x, d.position.y, d.position.z, d.velocity.x, d.velocity.y, d.velocity.z, d.mach];

/** `TrajectoryStep.at_time`: the endpoint-Hermite interpolant of one accepted step (mach is linear). */
function atTime(a: Raw, b: Raw, time: number): Raw {
    const h = b.time - a.time;
    const u = (time - a.time) / h;
    const u2 = u * u;
    const u3 = u2 * u;
    const h00 = 2.0 * u3 - 3.0 * u2 + 1.0;
    const h10 = u3 - 2.0 * u2 + u;
    const h01 = -2.0 * u3 + 3.0 * u2;
    const h11 = u3 - u2;
    const dh00 = (6.0 * u2 - 6.0 * u) / h;
    const dh10 = 3.0 * u2 - 4.0 * u + 1.0;
    const dh01 = (-6.0 * u2 + 6.0 * u) / h;
    const dh11 = 3.0 * u2 - 2.0 * u;
    const comp = (c: "x" | "y" | "z") => ({
        p: a.position[c] * h00 + a.velocity[c] * (h * h10) + b.position[c] * h01 + b.velocity[c] * (h * h11),
        v: a.position[c] * dh00 + a.velocity[c] * dh10 + b.position[c] * dh01 + b.velocity[c] * dh11,
    });
    const x = comp("x");
    const y = comp("y");
    const z = comp("z");
    return {
        time,
        position: { x: x.p, y: y.p, z: z.p },
        velocity: { x: x.v, y: y.v, z: z.v },
        mach: a.mach + (b.mach - a.mach) * u,
    };
}

/** The independent reference: bisection on the cubic Hermite of the first step whose ends bracket the target. */
function firstCrossing(points: Raw[], key: Key, target: number): Raw {
    const get = GET[key];
    for (let i = 0; i + 1 < points.length; i++) {
        const a = points[i];
        const b = points[i + 1];
        const k0 = get(a);
        const k1 = get(b);
        if (!((k0 <= target && target <= k1) || (k1 <= target && target <= k0))) continue;
        if (k0 === target) return a;
        let lo = a.time;
        let hi = b.time;
        const flo = k0 - target;
        let loNeg = flo < 0;
        for (let n = 0; n < 200; n++) {
            const mid = 0.5 * (lo + hi);
            const fmid = get(atTime(a, b, mid)) - target;
            if (fmid < 0 === loNeg) lo = mid;
            else hi = mid;
        }
        return atTime(a, b, 0.5 * (lo + hi));
    }
    throw new Error(`reference trajectory does not reach ${key} = ${target}`);
}

/** A value of every key strictly inside a step of the reference trajectory (so a crossing must be interpolated). */
function targets(points: Raw[]): Record<Key, number> {
    const n = points.length;
    const between = (key: Key, k: number, frac: number, k2?: number) => {
        const get = GET[key];
        const a = get(points[k]);
        const b = get(points[Math.min(k2 === undefined ? k + 1 : k2, n - 1)]);
        return a + frac * (b - a);
    };
    const f = Math.floor;
    return {
        time: between("time", f(n / 3), 0.4),
        // on the way down: the speed of sound is flat near the apex
        mach: between("mach", f((4 * n) / 5), 0.5, f((4 * n) / 5) + 20),
        "position.x": between("position.x", f(n / 3), 0.37),
        "position.y": between("position.y", f(n / 10), 0.5),
        "position.z": between("position.z", f(n / 3), 0.5),
        "velocity.x": between("velocity.x", f(n / 2), 0.45),
        "velocity.y": between("velocity.y", f(n / 2), 0.45),
        "velocity.z": between("velocity.z", f(n / 2), 0.45),
    };
}

const UNREACHABLE: Record<Key, number> = {
    time: 1e6,
    mach: 1e9,
    "position.x": 1e8,
    "position.y": 1e7,
    "position.z": 1e7,
    "velocity.x": 1e6,
    "velocity.y": 1e6,
    "velocity.z": 1e6,
};

(WASM_AVAILABLE ? describe : describe.skip).each(methods)("integrateRawAt $name", ({ method }) => {
    const calc = () => new Calculator({ method });

    /** The accepted steps of the method's trajectory (`integrate(shot, Mile(100), dense_output=True)`). */
    async function densePoints(shot: Shot): Promise<Raw[]> {
        const hit = await calc().fire({ shot, trajectoryRange: UNew.Mile(100), denseOutput: true, raiseRangeError: false });
        expect(hit.denseSteps).toBeDefined();
        return hit.denseSteps!;
    }

    // region (1) the returned point is the crossing on the Hermite of the first bracketing step

    test.each(KEYS)("the point is the crossing on the Hermite of the first bracketing step (%s)", async (key) => {
        const shot = makeShot();
        const points = await densePoints(shot);
        const target = targets(points)[key];
        const expected = firstCrossing(points, key, target);
        const [raw, full] = await calc().integrateRawAt(shot, key, target);
        const got = rawTuple(raw);
        const want = rawTuple(expected);
        // A method's step stream is deterministic: the crossing agrees with the independent search to round-off.
        got.forEach((g, i) => expectApprox(g, want[i], { abs: 1e-6 }, `${key}=${target} component ${i}`));
        expectApprox(GET[key](raw), target, { abs: 1e-9 });
        expect(full.time).toBeDefined();
        expectApprox(full.time, raw.time, {});
        expectApprox(full.distance.In(Unit.Foot), raw.position.x, { abs: 1e-6 });
        expectApprox(full.height.In(Unit.Foot), raw.position.y, { abs: 1e-6 });
    });

    test("velocity.y = 0 is the apex row of the filter (same step, same Hermite root)", async () => {
        const shot = makeShot();
        const [raw] = await calc().integrateRawAt(shot, "velocity.y", 0.0);
        const apex = await calc().findApex(shot);
        expectApprox(raw.time, apex.time, { abs: 1e-6 });
        expectApprox(raw.position.x, apex.distance.In(Unit.Foot), { abs: 1e-5 });
        expectApprox(raw.position.y, apex.height.In(Unit.Foot), { abs: 1e-5 });
        expectApprox(raw.velocity.y, 0.0, { abs: 1e-9 });
    });

    test("position.y crosses a height twice (up, then down): the first crossing, on the way up, is returned", async () => {
        const shot = makeShot();
        const apex = await calc().findApex(shot);
        const target = 0.5 * apex.height.In(Unit.Foot);
        const [raw] = await calc().integrateRawAt(shot, "position.y", target);
        expect(raw.velocity.y).toBeGreaterThan(0.0);
        expect(raw.time).toBeLessThan(apex.time);
        expectApprox(raw.position.y, target, { abs: 1e-9 });
    });

    // endregion

    // region (3) a target that is not reached raises InterceptionError carrying the last data

    test.each(KEYS)("an unreached target raises InterceptionError carrying the last data (%s)", async (key) => {
        const error = await calc().integrateRawAt(makeShot(), key, UNREACHABLE[key]).then(() => undefined, (e: unknown) => e);
        expect(error).toBeInstanceOf(InterceptionError);
        const e = error as InterceptionError;
        expect(e.message).toContain("Intercept point not found");
        expect(e.lastData).toHaveLength(2);
        const [raw, full]: [Raw, TrajectoryData] = e.lastData;
        expect(full.time).toBeDefined();
        // the last integrated point: the flight ended (minimum velocity, drop or altitude), well after launch
        expect(raw.time).toBeGreaterThan(1.0);
        expectApprox(full.time, raw.time, {});
        expectApprox(full.distance.In(Unit.Foot), raw.position.x, { abs: 1e-6 });
        expect(GET[key](raw)).not.toBe(UNREACHABLE[key]);
    });

    test("an unknown key is an error that says so (Python: AttributeError)", async () => {
        await expect(calc().integrateRawAt(makeShot(), "velocity", 100.0)).rejects.toThrow(InvalidArgumentError);
        await expect(calc().integrateRawAt(makeShot(), "velocity", 100.0)).rejects.toThrow("Cannot interpolate on 'velocity'");
    });

    // endregion

    // region (4) edges: a crossing inside the first step, a target equal to the launch value

    test("with a tiny elevation the apex is inside the first step (bclibc C8a): it must be found, not skipped", async () => {
        const shot = makeShot(0.001);
        const [raw] = await calc().integrateRawAt(shot, "velocity.y", 0.0);
        const vy0 = (800 / 0.3048) * Math.sin((0.001 * Math.PI) / 180);
        expectApprox(raw.velocity.y, 0.0, { abs: 1e-9 });
        // vacuum estimate v_y0 / g: drag changes it by a fraction of a percent; Euler is a few percent off in a single step
        expectApprox(raw.time, vy0 / (9.80665 / 0.3048), { rel: 0.1 });
        expect(raw.position.x).toBeGreaterThan(0.0);
    });

    test.each([
        ["time", (p: Raw) => p.time],
        ["position.x", (p: Raw) => p.position.x],
    ] as const)("a target equal to the launch value returns the launch state, as in bclibc (%s)", async (key, valueOf) => {
        const [raw] = await calc().integrateRawAt(makeShot(), key, 0.0);
        expect(valueOf(raw)).toBe(0.0);
        expectApprox(raw.time, 0.0, { abs: 1e-12 });
        expectApprox(raw.position.x, 0.0, { abs: 1e-12 });
        expectApprox(raw.position.y, -UNew.Meter(0.05).In(Unit.Foot), { abs: 1e-9 });
        expectApprox(raw.velocity.x, (800 / 0.3048) * Math.cos((3.0 * Math.PI) / 180), { rel: 1e-6 });
    });

    // endregion
});
