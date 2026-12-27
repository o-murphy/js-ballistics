/**
 * Convergence of the js wrapper (bclibc ABI v3 through WebAssembly) with the Python spec.
 *
 * The fixture `convergence.json` (bclibc `tests/convergence/`, README there; the submodule `lib/bclibc`) holds shots and, for every
 * integration method and operation, the numbers the pure-Python engines of py_ballisticcalc produce, with the tolerance each must
 * meet: `|actual - expected| <= abs + rel * |expected|` (flags and row counts exactly). Every case is run through the public API
 * (`Calculator`, `Shot`, `Ammo`, ...), the shots are built from the raw units of the fixture (the key suffix is the unit) with the
 * library's own unit classes, no shared code with the generator. A case that fails is a disagreement between the core (or the
 * wrapper) and the spec: do not loosen a tolerance to hide it, report it.
 *
 * Where the fixture is looked for: `$BCLIBC_CONVERGENCE_DIR` (a directory with `convergence.json`), else
 * `lib/bclibc/tests/convergence`. A missing fixture skips the tests locally, with the reason, and FAILS them with `CI` set, so that
 * the check can never be skipped silently there.
 *
 * Skip list (operations or options the public js API cannot express): NONE. Every op of schema 1 (`integrate`, `zero_angle`,
 * `find_zero_angle`, `zero_point`, `find_zero_point`, `integrate_raw_at`, `find_apex`, `find_max_range`) and every shot option
 * (winds with `until`, look angle, hold, cant, powder sensitivity, custom drag table, vacuum, engine `config`) goes through the
 * public API. An unknown op or config name throws (it is never skipped silently): see `SKIPPED` (kept empty on purpose).
 *
 * Known disagreements (`FINDINGS`) are strict expected failures: while the core still disagrees they pass as "known disagreement";
 * as soon as the core agrees with the spec they FAIL, so that the entry is removed. To see them as plain failures, empty FINDINGS.
 */
import { describe, expect, test } from "@jest/globals";
import { existsSync, readFileSync } from "fs";
import { resolve } from "path";
import { WASM_AVAILABLE } from "./wasmAvailable";
import {
    Ammo,
    Atmo,
    Calculator,
    DragModel,
    DragTables,
    IntegrationMethod,
    Shot,
    UNew,
    Unit,
    Vacuum,
    Weapon,
    Wind,
} from "../src";
import type { BaseTrajData, Config, TrajectoryData } from "../src";

const SUPPORTED_SCHEMA = 1;
const FIXTURE_NAME = "convergence.json";
const IN_CI = ["1", "true", "yes"].includes((process.env.CI ?? "").toLowerCase());

// ----------------------------------------------------------------------------------------------------------------------------
// Fixture
// ----------------------------------------------------------------------------------------------------------------------------

type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
interface Shot24 {
    id: string;
    bullet: { drag_model: string; drag_table: [number, number][] | null; bc: number; weight_gr: number; diameter_in: number; length_in: number };
    muzzle_velocity_mps: number;
    powder: { use_sensitivity: boolean; temp_modifier_per_15c: number; baseline_powder_temp_c?: number };
    weapon: { sight_height_in: number; twist_in: number; zero_elevation_deg: number };
    atmo: { altitude_m: number; pressure_hpa: number; temperature_c: number; humidity_pct: number; powder_temp_c: number };
    winds: { speed_mps: number; direction_from_deg: number; until_m: number | null }[];
    look_angle_deg: number;
    relative_angle_deg: number;
    cant_deg: number;
    config: Record<string, number>;
}
interface Case {
    id: string;
    shot: string;
    method: string;
    op: string;
    params: Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
    oracle: string;
    tolerance: "fixed" | "adaptive";
    expected: Record<string, Json>;
}
interface Doc {
    meta: { schema_version: number };
    field_kinds: Record<string, string>;
    tolerances: Record<string, Record<string, { abs: number; rel: number }>>;
    shots: Shot24[];
    cases: Case[];
}

function fixturePath(): string {
    const dir = process.env.BCLIBC_CONVERGENCE_DIR;
    return dir ? resolve(dir, FIXTURE_NAME) : resolve(process.cwd(), "lib/bclibc/tests/convergence", FIXTURE_NAME);
}

function load(): { doc: Doc | null; reason: string } {
    const path = fixturePath();
    if (!existsSync(path)) {
        return { doc: null, reason: `no ${FIXTURE_NAME} at ${path}: set BCLIBC_CONVERGENCE_DIR or init the bclibc submodule (tests/convergence)` };
    }
    const doc = JSON.parse(readFileSync(path, "utf8")) as Doc;
    if (doc.meta.schema_version !== SUPPORTED_SCHEMA) {
        throw new Error(`convergence.json schema ${doc.meta.schema_version}, this test reads ${SUPPORTED_SCHEMA}`);
    }
    return { doc, reason: "" };
}

const { doc: DOC, reason: MISSING_REASON } = load();
const CASES: Case[] = DOC?.cases ?? [];
const SHOTS = new Map<string, Shot24>((DOC?.shots ?? []).map((s) => [s.id, s]));

const METHODS: Record<string, IntegrationMethod> = {
    euler: IntegrationMethod.EULER,
    rk4: IntegrationMethod.RK4,
    verlet: IntegrationMethod.VELOCITY_VERLET,
    rkck: IntegrationMethod.CASH_KARP,
    dopri: IntegrationMethod.DOPRI,
    tsitouras: IntegrationMethod.TSITOURAS,
};

/** Engine config overrides: the fixture uses the core names, `Config` the js ones (units: ft/s^2, fps, ft ... as in the core). */
const CONFIG_NAMES: Record<string, keyof Config> = {
    cGravityConstant: "gravityConstant",
    cMinimumVelocity: "minimumVelocity",
    cMinimumAltitude: "minimumAltitude",
    cMaximumDrop: "maximumDrop",
    cStepMultiplier: "stepMultiplier",
    cZeroFindingAccuracy: "zeroFindingAccuracy",
    cMaxIterations: "maxIterations",
};

/** Operations / options the public API cannot express (documented skips). Empty on purpose: nothing is skipped. */
const SKIPPED: { id: string; reason: string }[] = [];

// ----------------------------------------------------------------------------------------------------------------------------
// Shot spec (raw units) -> js objects
// ----------------------------------------------------------------------------------------------------------------------------

function buildShot(spec: Shot24): Shot {
    const b = spec.bullet;
    let table;
    if (b.drag_model === "G1") table = DragTables.G1;
    else if (b.drag_model === "G7") table = DragTables.G7;
    else {
        expect(b.drag_model).toBe("custom");
        table = b.drag_table!.map(([Mach, CD]) => ({ Mach, CD }));
    }
    const dm = new DragModel({
        bc: b.bc,
        dragTable: table,
        weight: UNew.Grain(b.weight_gr),
        diameter: UNew.Inch(b.diameter_in),
        length: UNew.Inch(b.length_in),
    });
    const mv = UNew.MPS(spec.muzzle_velocity_mps);
    const p = spec.powder;
    const ammo = p.use_sensitivity
        ? new Ammo({ dm, mv, powderTemp: UNew.Celsius(p.baseline_powder_temp_c!), tempModifier: p.temp_modifier_per_15c, usePowderSensitivity: true })
        : new Ammo({ dm, mv });
    const w = spec.weapon;
    const weapon = new Weapon({ sightHeight: UNew.Inch(w.sight_height_in), twist: UNew.Inch(w.twist_in), zeroElevation: UNew.Degree(w.zero_elevation_deg) });
    const a = spec.atmo;
    // pressure 0 is the vacuum (`Vacuum` is the js class of it; an `Atmo` with pressure 0 is the same to the core)
    const atmo =
        a.pressure_hpa === 0
            ? new Vacuum({ altitude: UNew.Meter(a.altitude_m), temperature: UNew.Celsius(a.temperature_c) })
            : new Atmo({
                  altitude: UNew.Meter(a.altitude_m),
                  pressure: UNew.hPa(a.pressure_hpa),
                  temperature: UNew.Celsius(a.temperature_c),
                  humidity: a.humidity_pct, // a percent (0 or >= 5), the setter reads > 1 as a percent
                  powderTemperature: UNew.Celsius(a.powder_temp_c),
              });
    if (a.pressure_hpa === 0) {
        // the Vacuum constructor has no powder temperature: the shot's powder temperature is the atmosphere's
        expect(a.powder_temp_c).toBe(a.temperature_c);
    }
    const winds = spec.winds.map(
        (x) =>
            new Wind({
                velocity: UNew.MPS(x.speed_mps),
                directionFrom: UNew.Degree(x.direction_from_deg),
                ...(x.until_m === null ? {} : { untilDistance: UNew.Meter(x.until_m) }),
            })
    );
    return new Shot({
        ammo,
        atmo,
        weapon,
        winds: winds.length ? winds : undefined,
        lookAngle: UNew.Degree(spec.look_angle_deg),
        relativeAngle: UNew.Degree(spec.relative_angle_deg),
        cantAngle: UNew.Degree(spec.cant_deg),
    });
}

function buildConfig(spec: Shot24): Partial<Config> {
    const config: Partial<Config> = {};
    for (const [name, value] of Object.entries(spec.config)) {
        const key = CONFIG_NAMES[name];
        if (!key) throw new Error(`convergence: unknown engine config name ${name}`);
        config[key] = value;
    }
    return config;
}

const calculators = new Map<string, Calculator>();
function calculator(method: string, config: Partial<Config>): Calculator {
    const key = `${method}/${JSON.stringify(config)}`;
    let c = calculators.get(key);
    if (!c) {
        c = new Calculator({ method: METHODS[method], config: config as Config });
        calculators.set(key, c);
    }
    return c;
}

// ----------------------------------------------------------------------------------------------------------------------------
// Results -> the fixture's expected structure (feet, seconds, fps, radians, ft.lbf)
// ----------------------------------------------------------------------------------------------------------------------------

function row(t: TrajectoryData): Record<string, number> {
    return {
        time: t.time,
        distance: t.distance.foot,
        height: t.height.foot,
        slant_height: t.slantHeight.foot,
        drop_angle: t.dropAngle.rad,
        windage: t.windage.foot,
        windage_angle: t.windageAngle.rad,
        slant_distance: t.slantDistance.foot,
        angle: t.angle.rad,
        velocity: t.velocity.fps,
        mach: t.mach,
        energy: t.energy.In(Unit.FootPound),
        density_ratio: t.densityRatio,
        drag: t.drag,
        flag: Number(t.flag),
    };
}

function raw(b: BaseTrajData): Record<string, Json> {
    return {
        time: b.time,
        position: [b.position.x, b.position.y, b.position.z],
        velocity: [b.velocity.x, b.velocity.y, b.velocity.z],
        mach: b.mach,
    };
}

async function runCase(calc: Calculator, shot: Shot, c: Case): Promise<Record<string, Json>> {
    const p = c.params;
    const dist = (m: number) => UNew.Meter(m);
    switch (c.op) {
        case "integrate": {
            const res = await calc.fire({
                shot,
                trajectoryRange: dist(p.max_range_m),
                trajectoryStep: dist(p.step_m),
                timeStep: p.time_step_s,
                filterFlags: p.flags,
                raiseRangeError: false,
            });
            return { rows: res.records.map(row) };
        }
        case "find_apex":
            return { row: row(await calc.findApex(shot)) };
        case "find_max_range": {
            const [d, a] = p.angle_bracket_deg ? await calc.findMaxRange(shot, p.angle_bracket_deg) : await calc.findMaxRange(shot);
            return { max_range: d.foot, max_range_angle: a.rad };
        }
        case "zero_angle":
            return { zero_angle: (await calc.zeroAngle(shot, dist(p.distance_m))).rad };
        case "find_zero_angle":
            return { zero_angle: (await calc.findZeroAngle(shot, dist(p.distance_m), p.lofted)).rad };
        case "zero_point": {
            const [a, t] = await calc.zeroPoint(shot, dist(p.distance_m));
            return { zero_angle: a.rad, row: row(t) };
        }
        case "find_zero_point": {
            const [a, t] = await calc.findZeroPoint(shot, dist(p.distance_m), p.lofted);
            return { zero_angle: a.rad, row: row(t) };
        }
        case "integrate_raw_at": {
            const [base, t] = await calc.integrateRawAt(shot, p.key, p.value);
            return { raw: raw(base), row: row(t) };
        }
    }
    throw new Error(`convergence: unknown operation ${c.op}`);
}

// ----------------------------------------------------------------------------------------------------------------------------
// Comparison
// ----------------------------------------------------------------------------------------------------------------------------

const RAW_KINDS: Record<string, string> = { time: "raw_time", position: "raw_position", velocity: "raw_velocity", mach: "raw_mach" };

/** (path, actual, expected, error, allowed) of a number outside its tolerance */
type Mismatch = [string, unknown, unknown, number, number];

function compare(actual: Json, expected: Json, path: string, doc: Doc, tol: Record<string, { abs: number; rel: number }>, out: Mismatch[]): void {
    if (expected !== null && typeof expected === "object" && !Array.isArray(expected)) {
        const a = actual as Record<string, Json>;
        const keys = (o: object) => Object.keys(o).sort().join(",");
        if (keys(a) !== keys(expected)) {
            out.push([`${path} (fields)`, keys(a), keys(expected), Infinity, 0]);
            return;
        }
        for (const [key, value] of Object.entries(expected)) compare(a[key], value, `${path}.${key}`, doc, tol, out);
        return;
    }
    if (Array.isArray(expected)) {
        const a = actual as Json[];
        if (a.length !== expected.length) {
            out.push([`${path} (length)`, a.length, expected.length, Infinity, 0]);
            return;
        }
        expected.forEach((e, i) => compare(a[i], e, `${path}[${i}]`, doc, tol, out));
        return;
    }
    const field = path.slice(path.lastIndexOf(".") + 1).split("[")[0];
    if (field === "flag") {
        if (actual !== expected) out.push([path, actual, expected, Infinity, 0]);
        return;
    }
    let kindKey = field;
    const parts = path.split(".");
    const rawAt = parts.indexOf("raw");
    if (rawAt >= 0) kindKey = RAW_KINDS[parts[rawAt + 1].split("[")[0]];
    const t = tol[doc.field_kinds[kindKey]];
    const a = actual as number;
    const e = expected as number;
    const allowed = t.abs + t.rel * Math.abs(e);
    const error = Math.abs(a - e);
    if (!(error <= allowed)) out.push([path, a, e, error, allowed]); // also catches NaN
}

async function checkCase(c: Case): Promise<Mismatch[]> {
    const spec = SHOTS.get(c.shot)!;
    const actual = await runCase(calculator(c.method, buildConfig(spec)), buildShot(spec), c);
    const out: Mismatch[] = [];
    compare(actual, c.expected as Json, "", DOC!, DOC!.tolerances[c.tolerance], out);
    return out;
}

// ----------------------------------------------------------------------------------------------------------------------------
// Known disagreements with the spec (findings), the same ones the ctypes and exts consumers of py-ballisticcalc list
// ----------------------------------------------------------------------------------------------------------------------------

interface Finding {
    id: string;
    reason: string;
    applies: (c: Case) => boolean;
    covers: (path: string, c: Case) => boolean;
}

const FINDINGS: Finding[] = [
    {
        id: "adaptive-stop-overshoot",
        reason:
            "a flight that ends on cMinimumAltitude or cMinimumVelocity is carried by the adaptive engines to the end of the last accepted " +
            "(large) step, where the spec stops within one small step of the limit: the last row is off by up to ~10 % in a steep downhill " +
            "shot, and tsitouras emits one more range row past the speed limit",
        applies: (c) => c.op === "integrate" && ["steep_down_45", "min_velocity_stop"].includes(c.shot) && c.tolerance === "adaptive",
        covers: (path) => path.startsWith(".rows"),
    },
];

function splitMismatches(c: Case, bad: Mismatch[]): Mismatch[] {
    return bad.filter((m) => !FINDINGS.some((f) => f.applies(c) && f.covers(m[0], c)));
}

function describeMismatches(c: Case, bad: Mismatch[]): string {
    const rank = (m: Mismatch) => (m[4] ? m[3] / m[4] : Infinity);
    const lines = [...bad]
        .sort((x, y) => rank(y) - rank(x))
        .slice(0, 8)
        .map(([path, a, e, err, allowed]) => `${path || "<root>"}: actual ${String(a)} expected ${String(e)} |err| ${err.toExponential(3)} > allowed ${allowed.toExponential(3)}`);
    return `${c.id} (${c.tolerance} tolerance, oracle ${c.oracle}): ${bad.length} value(s) outside tolerance\n${lines.join("\n")}`;
}

// ----------------------------------------------------------------------------------------------------------------------------
// The tests
// ----------------------------------------------------------------------------------------------------------------------------

describe("convergence fixture (bclibc tests/convergence)", () => {
    test("fixture is available (skipped locally, failed in CI, when it is not)", () => {
        if (DOC === null) {
            if (IN_CI) throw new Error(`convergence fixture missing: ${MISSING_REASON}`);
            console.warn(`SKIPPED convergence tests: ${MISSING_REASON}`);
            return;
        }
        expect(CASES.length).toBeGreaterThan(0);
        expect(new Set(CASES.map((c) => c.method))).toEqual(new Set(Object.keys(METHODS)));
        expect(new Set(CASES.map((c) => c.id)).size).toBe(CASES.length);
        // nothing is skipped silently: every op is implemented, every config name is known, every shot builds
        expect(new Set(CASES.map((c) => c.op))).toEqual(
            new Set(["integrate", "find_apex", "find_max_range", "zero_angle", "find_zero_angle", "zero_point", "find_zero_point", "integrate_raw_at"])
        );
        for (const s of DOC.shots) {
            buildConfig(s);
            buildShot(s);
        }
        expect(SKIPPED).toEqual([]);
    });

    // without the WASM build (a local stub run) the cases below are not registered (CI refuses to run without the build: jest.config.js)
    const available = DOC !== null && WASM_AVAILABLE;

    if (available) {
        test.each(CASES.map((c) => [c.id, c] as const))("%s", async (_id, c) => {
            const unexplained = splitMismatches(c, await checkCase(c));
            expect(unexplained.length ? describeMismatches(c, unexplained) : "").toBe("");
        });

        const known = FINDINGS.flatMap((f) => CASES.filter(f.applies).map((c) => [`${f.id}::${c.id}`, f, c] as const));
        if (known.length) {
            describe("known disagreements (strict expected failures)", () => {
                test.each(known)("%s", async (_id, f, c) => {
                    const explained = (await checkCase(c)).filter((m) => f.covers(m[0], c));
                    expect(explained.length ? "" : `XPASS(strict): ${c.id} agrees with the spec now, remove finding ${f.id} (${f.reason})`).toBe("");
                    expect(explained.length).toBeGreaterThan(0);
                });
            });
        }
    }
});

/** The comparison rule itself, on made-up numbers (guards against a comparator that accepts anything). */
describe("convergence comparator", () => {
    const doc = {
        field_kinds: { time: "time", flag: "flag", distance: "length" },
        tolerances: {},
    } as unknown as Doc;
    const tol = { time: { abs: 1e-9, rel: 1e-7 }, length: { abs: 1e-7, rel: 1e-7 } };
    const cmp = (a: Json, e: Json) => {
        const out: Mismatch[] = [];
        compare(a, e, "", doc, tol, out);
        return out.map((m) => m[0]);
    };
    test("number: |a-e| <= abs + rel*|e|", () => {
        expect(cmp({ time: 100 + 9e-6 } as Json, { time: 100 } as Json)).toEqual([]);
        expect(cmp({ time: 100 + 2e-5 } as Json, { time: 100 } as Json)).toEqual([".time"]);
        expect(cmp({ time: NaN } as Json, { time: 1 } as Json)).toEqual([".time"]);
    });
    test("flags and row counts exactly", () => {
        expect(cmp({ rows: [{ flag: 8 }] } as Json, { rows: [{ flag: 9 }] } as Json)).toEqual([".rows[0].flag"]);
        expect(cmp({ rows: [{ flag: 8 }] } as Json, { rows: [{ flag: 8 }, { flag: 8 }] } as Json)).toEqual([".rows (length)"]);
    });
    test("a perturbed expected value fails the matching field only", () => {
        expect(cmp({ rows: [{ distance: 1000, time: 1 }] } as Json, { rows: [{ distance: 1000.01, time: 1 }] } as Json)).toEqual([".rows[0].distance"]);
    });
});
