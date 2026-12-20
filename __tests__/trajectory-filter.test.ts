/**
 * The sampling and the flags of the trajectory table on all six integration methods: `TestTrajectoryDataFilter` of
 * py_ballisticcalc's tests/test_trajectory.py and the two flag/time-step tests of tests/test_incomplete_shots.py that were
 * missing here (same shots, same expected values). The part of `test_range_sample_resets_time_sample_clock` that drives the
 * Python `TrajectoryDataFilter` class directly has no counterpart: the filter is inside bclibc.
 */
import { describe, expect, test } from "@jest/globals";
import { WASM_AVAILABLE } from "./wasmAvailable";
import { methods } from "./integrationMethods";
import { Ammo, Atmo, DragModel, DragTables, TrajFlag, UNew, Unit, Weapon } from "../src";
import { Calculator } from "../src/interface";
import { Shot } from "../src/shot";

/** `_mk_shot` of TestTrajectoryDataFilter. */
const mkShot = (mvFps = 2600.0) =>
    new Shot({
        ammo: new Ammo({ dm: new DragModel({ bc: 0.243, dragTable: DragTables.G7 }), mv: UNew.FPS(mvFps) }),
        weapon: new Weapon(),
        atmo: Atmo.icao(),
    });

/** `create_5_56_mm_shot`. */
const shot556 = () =>
    new Shot({
        weapon: new Weapon(),
        ammo: new Ammo({
            dm: new DragModel({ bc: 0.151, dragTable: DragTables.G7, weight: UNew.Grain(62), diameter: UNew.Millimeter(5.56), length: UNew.Millimeter(21.0) }),
            mv: UNew.MPS(900),
        }),
    });

const yards = (td: { distance: { In(u: number): number } }) => td.distance.In(Unit.Yard);

(WASM_AVAILABLE ? describe : describe.skip).each(methods)("trajectory data filter $name", ({ method }) => {
    const calc = () => new Calculator({ method });

    test("range interpolation with sparse history", async () => {
        const res = await calc().fire({ shot: mkShot(2400.0), trajectoryRange: UNew.Yard(350), trajectoryStep: UNew.Yard(137) });
        const ranges = res.samples.filter((td) => td.flag & TrajFlag.RANGE);
        expect(ranges.length).toBeGreaterThanOrEqual(2);
        const nonzero = ranges.slice(0, -1).map(yards).filter((y) => y > 1.0);
        expect(Math.abs(nonzero[0] / 137 - 1)).toBeLessThan(0.03);
        expect(nonzero.length < 2 || Math.abs(nonzero[1] / 274 - 1) < 0.03).toBe(true);
    });

    test("time step sampling generates rows", async () => {
        const res = await calc().fire({ shot: mkShot(2400.0), trajectoryRange: UNew.Yard(300), timeStep: 0.02, raiseRangeError: false });
        expect(res.samples.length).toBeGreaterThan(2);
        expect(res.samples.some((td) => td.flag & TrajFlag.RANGE)).toBe(true);
    });

    test("ZERO_UP then ZERO_DOWN ordering", async () => {
        const shot = mkShot(2700.0);
        shot.weapon = new Weapon({ sightHeight: UNew.Inch(2), zeroElevation: UNew.MOA(3.0) });
        const res = await calc().fire({ shot, trajectoryRange: UNew.Yard(400), trajectoryStep: UNew.Yard(10), filterFlags: TrajFlag.ZERO });
        const flags = res.events.filter((td) => td.flag & TrajFlag.ZERO).map((td) => td.flag);
        // if zero crossings exist, the first includes ZERO_UP and a later one ZERO_DOWN
        expect(flags.length === 0 || (flags[0] & TrajFlag.ZERO_UP) !== 0).toBe(true);
        expect(flags.length < 2 || (flags[flags.length - 1] & TrajFlag.ZERO_DOWN) !== 0).toBe(true);
    });

    test("MACH crossing is detected with large range and time steps", async () => {
        const res = await calc().fire({ shot: mkShot(3000.0), trajectoryRange: UNew.Yard(1200), trajectoryStep: UNew.Yard(200), timeStep: 0.01, filterFlags: TrajFlag.MACH });
        expect(res.flag(TrajFlag.MACH)).toBeDefined();
    });

    test("ZERO_DOWN only when the start is above the sight line", async () => {
        const shot = mkShot(2650.0);
        shot.weapon = new Weapon({ sightHeight: UNew.Inch(-2), zeroElevation: UNew.Degree(0.0) });
        const res = await calc().fire({ shot, trajectoryRange: UNew.Yard(400), trajectoryStep: UNew.Yard(25), filterFlags: TrajFlag.ZERO });
        expect(res.flag(TrajFlag.ZERO_UP)).toBeUndefined();
        expect(res.flag(TrajFlag.ZERO_DOWN)).toBeDefined();
    });

    test("range steps do not exceed the limit", async () => {
        const rng = UNew.Yard(250);
        const res = await calc().fire({ shot: mkShot(2500.0), trajectoryRange: rng, trajectoryStep: UNew.Yard(60) });
        const rows = res.samples.filter((td) => td.flag & TrajFlag.RANGE);
        expect(rows.length).toBeGreaterThanOrEqual(2);
        for (const row of rows) expect(yards(row)).toBeLessThanOrEqual(250 + 1e-6);
    });

    test("APEX is flagged once", async () => {
        const shot = mkShot(800.0);
        shot.weapon.zeroElevation = UNew.Degree(5.0);
        const res = await calc().fire({ shot, trajectoryRange: UNew.Yard(800), trajectoryStep: UNew.Yard(25), filterFlags: TrajFlag.APEX });
        expect(res.events.filter((td) => td.flag & TrajFlag.APEX).length).toBe(1);
    });

    test("ZERO and MACH flags both present", async () => {
        const shot = mkShot(3000.0);
        shot.weapon.zeroElevation = UNew.MOA(2.0);
        const res = await calc().fire({ shot, trajectoryRange: UNew.Yard(1200), trajectoryStep: UNew.Yard(100), filterFlags: TrajFlag.ZERO | TrajFlag.MACH });
        expect(res.flag(TrajFlag.MACH)).toBeDefined();
        expect(res.events.filter((td) => td.flag & TrajFlag.ZERO).length).toBeGreaterThanOrEqual(1);
    });

    test("records keep the events while the samples annotate the schedule", async () => {
        const c = calc();
        const shot = mkShot(2750.0);
        await c.setWeaponZero(shot, UNew.Yard(200));
        const res = await c.fire({ shot, trajectoryRange: UNew.Yard(600), trajectoryStep: UNew.Yard(200), filterFlags: TrajFlag.ZERO });
        const eventRows = res.events.filter((td) => td.flag & TrajFlag.ZERO);
        const sampleRows = res.samples.filter((td) => td.flag & TrajFlag.RANGE);
        expect(eventRows.length).toBeGreaterThan(0);
        expect(sampleRows.length).toBeGreaterThan(0);
        expect(eventRows.every((td) => !(td.flag & TrajFlag.RANGE))).toBe(true);
        const gaps = eventRows.flatMap((e) => sampleRows.map((s) => Math.abs(e.time - s.time)));
        expect(Math.min(...gaps)).toBeGreaterThan(0.0);
        expect(Math.min(...gaps)).toBeLessThan(1e-5);
        expect(res.samples.some((td) => td.flag & TrajFlag.ZERO)).toBe(true);
        expect(res.records.length).toBe(res.samples.length + res.events.length);
        for (const event of eventRows) {
            const closest = sampleRows.reduce((a, b) => (Math.abs(b.time - event.time) < Math.abs(a.time - event.time) ? b : a));
            expect(res.samples.some((s) => s.time === closest.time && s.flag & event.flag)).toBe(true);
        }
    });

    test("a ZERO event and a RANGE sample are independent rows", async () => {
        const c = calc();
        const shot = mkShot(2750.0);
        await c.setWeaponZero(shot, UNew.Yard(200));
        const res = await c.fire({ shot, trajectoryRange: UNew.Yard(600), trajectoryStep: UNew.Yard(200), filterFlags: TrajFlag.ZERO });
        const zeroRows = res.events.filter((td) => td.flag & TrajFlag.ZERO);
        expect(zeroRows.length).toBeGreaterThan(0);
        expect(res.samples.filter((td) => td.flag & TrajFlag.RANGE).length).toBeGreaterThan(0);
        expect(zeroRows.every((td) => !(td.flag & TrajFlag.RANGE))).toBe(true);
    });

    test("combined flags: ZERO_DOWN keeps its own interpolated state", async () => {
        const dm = new DragModel({ bc: 0.243, dragTable: DragTables.G7 });
        const shot = new Shot({ weapon: new Weapon(), ammo: new Ammo({ dm, mv: UNew.MPS(800) }) });
        const c = calc();
        await c.setWeaponZero(shot, UNew.Meter(200));
        const hit = await c.fire({ shot, trajectoryRange: UNew.Meter(300), trajectoryStep: UNew.Meter(100), filterFlags: TrajFlag.ALL });
        const td = hit.flag(TrajFlag.ZERO_DOWN);
        expect(td).toBeDefined();
        expect(td!.flag).toBe(TrajFlag.ZERO_DOWN);
    });

    // tests/test_incomplete_shots.py
    test("time step recording and range steps", async () => {
        const res = await calc().fire({ shot: shot556(), trajectoryRange: UNew.Yard(5), timeStep: 0.001 });
        expect(res.samples.length).toBeGreaterThanOrEqual(2);
        expect(res.samples[1].flag & TrajFlag.RANGE).toBeTruthy();
    });

    test("MACH, ZERO and APEX flags are found", async () => {
        const shot = new Shot({ weapon: new Weapon({ sightHeight: UNew.Inch(1.5) }), ammo: shot556().ammo });
        shot.relativeAngle = UNew.Degree(0.5);
        const res = await calc().fire({ shot, trajectoryRange: UNew.Yard(1000), filterFlags: TrajFlag.ALL });
        const z = res.flag(TrajFlag.ZERO);
        expect(z !== undefined && z.flag & TrajFlag.ZERO).toBeTruthy();
        const m = res.flag(TrajFlag.MACH);
        expect(m !== undefined && m.flag & TrajFlag.MACH).toBeTruthy();
        const a = res.flag(TrajFlag.APEX);
        expect(a !== undefined && a.flag & TrajFlag.APEX).toBeTruthy();
    });
});
