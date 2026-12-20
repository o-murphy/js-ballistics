/**
 * The flat C ABI of bclibc (`bclibc_ffi.h`, `BCLIBCFFI_*`) as a WebAssembly module that imports nothing and has
 * its own memory: layout of its structs, memory helpers, and the errors it returns.
 *
 * Nothing here is generated: the byte offsets of the fields are asked of the module itself once, at load time
 * (`BCLIBCFFI_get_layout`, computed with `offsetof`/`sizeof` by the compiler that built it), so this file cannot
 * drift from the C structs.
 */

import * as Exceptions from "../exceptions";
import { UNew } from "../unit";
import type { _BaseTrajData, _TrajectoryData } from "./types";

/** Exports of the module (a reactor, built by bclibc's `make wasm`). */
export interface BclibcExports {
    memory: WebAssembly.Memory;
    malloc(size: number): number;
    free(ptr: number): void;
    _initialize?(): void;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    [name: string]: any;
}

/** The version of the C ABI this wrapper was written against (`BCLIBCFFI_ABI_VERSION_*` of `bclibc_ffi.h`). */
export const ABI_VERSION_MAJOR = 3;
export const ABI_VERSION_MINOR = 0;
export const ABI_VERSION_PATCH = 0;
export const ABI_VERSION = `${ABI_VERSION_MAJOR}.${ABI_VERSION_MINOR}.${ABI_VERSION_PATCH}`;

/**
 * What `BCLIBCFFI_get_layout()` must report for a wasm32 build (`bclibc_ffi.h`, ABI v3): for each struct, in this
 * order, its `sizeof` and then the `offsetof` of every member in declaration order, `reserved*` and nested struct
 * members included. Names are the C member names. The table is the contract the module is compared against at load
 * time, value by value (see `checkLayout`); it is written out, not read back from the module.
 */
const LAYOUT = {
    baseTraj: {
        size: 64,
        fields: { time: 0, px: 8, py: 16, pz: 24, vx: 32, vy: 40, vz: 48, mach: 56 },
    },
    traj: {
        size: 128,
        fields: {
            time: 0,
            distance_ft: 8,
            velocity_fps: 16,
            mach: 24,
            height_ft: 32,
            slant_height_ft: 40,
            drop_angle_rad: 48,
            windage_ft: 56,
            windage_angle_rad: 64,
            slant_distance_ft: 72,
            angle_rad: 80,
            density_ratio: 88,
            drag: 96,
            energy_ft_lb: 104,
            ogw_lb: 112,
            flag: 120,
            reserved: 124,
        },
    },
    error: {
        size: 744,
        fields: {
            code: 0,
            reserved0: 4,
            message: 8,
            f64_0: 520,
            f64_1: 528,
            f64_2: 536,
            i32_0: 544,
            reserved1: 548,
            raw_data: 552,
            full_data: 616,
        },
    },
    config: {
        size: 56,
        fields: {
            cStepMultiplier: 0,
            cZeroFindingAccuracy: 8,
            cMinimumVelocity: 16,
            cMaximumDrop: 24,
            cMaxIterations: 32,
            reserved: 36,
            cGravityConstant: 40,
            cMinimumAltitude: 48,
        },
    },
    wind: {
        size: 32,
        fields: { velocity_fps: 0, direction_from_rad: 8, until_distance_ft: 16, max_distance_ft: 24 },
    },
    shot: {
        size: 168,
        fields: {
            bc: 0,
            weight_grain: 8,
            diameter_inch: 16,
            length_inch: 24,
            muzzle_velocity_fps: 32,
            sight_height_ft: 40,
            twist_inch: 48,
            temp_c: 56,
            pressure_hpa: 64,
            altitude_ft: 72,
            humidity: 80,
            look_angle_rad: 88,
            barrel_elevation_rad: 96,
            barrel_azimuth_rad: 104,
            cant_angle_rad: 112,
            latitude_deg: 120,
            azimuth_deg: 128,
            calc_step: 136,
            drag_table_size: 144,
            wind_count: 148,
            mach_data: 152,
            cd_data: 156,
            winds: 160,
        },
    },
    maxRange: { size: 16, fields: { max_range_ft: 0, angle_at_max_rad: 8 } },
    zeroPoint: { size: 144, fields: { angle_rad: 0, point: 8, has_point: 136, reserved: 140 } },
    zeroInit: {
        size: 48,
        fields: {
            status: 0,
            reserved: 4,
            look_angle_rad: 8,
            slant_range_ft: 16,
            target_x_ft: 24,
            target_y_ft: 32,
            start_height_ft: 40,
        },
    },
    stepStats: {
        size: 16,
        fields: { integration_step_count: 0, accepted: 4, rejected: 8, reserved: 12 },
    },
} as const;

type LayoutName = keyof typeof LAYOUT;
export type StructLayout<N extends LayoutName> = { size: number } & { [F in keyof (typeof LAYOUT)[N]["fields"]]: number };
export type Layout = { [N in LayoutName]: StructLayout<N> };

/** The structs of `BCLIBCFFI_get_layout`, in the order of the table, as `bclibc_ffi.h` names them. */
export const LAYOUT_STRUCTS = [
    "BaseTrajData",
    "TrajectoryData",
    "Error",
    "Config",
    "Wind",
    "Shot",
    "MaxRangeResult",
    "ZeroPointResult",
    "ZeroInit",
    "StepStats",
] as const;

const LAYOUT_NAMES = Object.keys(LAYOUT) as LayoutName[];

/** The table a wasm32 build of ABI v3 reports: `sizeof` of every struct, then its member offsets. */
export const EXPECTED_LAYOUT: readonly number[] = LAYOUT_NAMES.flatMap((n) => [
    LAYOUT[n].size,
    ...Object.values(LAYOUT[n].fields),
]);

/** `BCLIBCFFI_LAYOUT_FIELD_COUNT`: number of int32 values of the table in ABI v3. */
export const LAYOUT_FIELD_COUNT = 97;

/** Index, in the values of `BCLIBCFFI_get_layout`, of the size of the struct `name` (its field offsets follow). */
export function layoutIndex(name: LayoutName): number {
    let i = 0;
    for (const n of LAYOUT_NAMES) {
        if (n === name) return i;
        i += 1 + Object.keys(LAYOUT[n].fields).length;
    }
    throw new Error(`no struct ${name} in the layout`);
}

/** Thrown at load time when the module is not a bclibc of the C ABI this wrapper was written for. */
export class AbiMismatchError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "AbiMismatchError";
    }
}

const VERSION_PREFIX = /^(\d+)\.(\d+)\.(\d+)/;
// what `git describe` appends to the last tag past it: "-<commits since the tag>-g<hash>"
const DESCRIBE_TAIL = /^-\d+-g[0-9a-f]+/;
// what a source build with no tag to describe reports: 0.1.0-git-<hash> or 0.1.0-dev
const UNTAGGED_BUILD = /^0\.1\.0-(?:git-[0-9a-zA-Z]+|dev)$/;

/**
 * Throws `AbiMismatchError` when the library is not usable by a wrapper written for the C ABI `major.minor`
 * (`bclibc_ffi.h`, "Versioning and growth"; same rule as py_ballisticcalc_ctypes `_loader.check_abi_version`).
 *
 * The library's version is the numeric MAJOR.MINOR.PATCH prefix of `BCLIBCFFI_get_version()`: compatible when its MAJOR
 * equals `major` and its MINOR is at least `minor`; PATCH is ignored. Skipped (no error): a string without a numeric
 * prefix, a development build before the v3.0.0 tag, which reports the `git describe` of its checkout
 * ("2.2.1-127-g1795b50": the previous major plus a describe tail), and the untagged source builds ("0.1.0-git-<hash>",
 * "0.1.0-dev").
 */
export function checkAbiVersion(version: string, major = ABI_VERSION_MAJOR, minor = ABI_VERSION_MINOR): void {
    const found = VERSION_PREFIX.exec(version);
    if (!found) return;
    const libMajor = Number(found[1]);
    const libMinor = Number(found[2]);
    if (libMajor === major) {
        if (libMinor < minor) {
            throw new AbiMismatchError(
                `bclibc ${version} is older than the C ABI ${major}.${minor} this wrapper was written for`
            );
        }
        return;
    }
    const rest = version.slice(found[0].length);
    if (libMajor < major && (DESCRIBE_TAIL.test(rest) || UNTAGGED_BUILD.test(version))) return; // pre-tag dev build
    throw new AbiMismatchError(
        `bclibc ${version} is not of the C ABI ${major} this wrapper was written for (${major}.${minor})`
    );
}

/**
 * Throws `AbiMismatchError` unless the first `fieldCount` values of the library's layout table equal `expected`
 * (every one of them: sizes and offsets). Values beyond `fieldCount` (structs a later minor version appends) are not
 * compared; a table shorter than `fieldCount` is an older library.
 */
export function checkLayout(
    values: ArrayLike<number>,
    expected: readonly number[] = EXPECTED_LAYOUT,
    fieldCount = LAYOUT_FIELD_COUNT
): void {
    if (values.length < fieldCount) {
        throw new AbiMismatchError(
            `the bclibc library is older than this wrapper: its layout table has ${values.length} values, ${fieldCount} expected`
        );
    }
    for (let index = 0; index < fieldCount; index++) {
        if (values[index] === expected[index]) continue;
        let position = 0;
        for (const name of LAYOUT_NAMES) {
            const fields = Object.keys(LAYOUT[name].fields);
            if (index < position + 1 + fields.length) {
                const what = index === position ? "sizeof" : `offset of ${fields[index - position - 1]}`;
                throw new AbiMismatchError(
                    `the layout of BCLIBCFFI_${LAYOUT_STRUCTS[LAYOUT_NAMES.indexOf(name)]} differs from the library's ` +
                        `(${what}: library ${values[index]}, wrapper ${expected[index]}): the bindings do not match the library`
                );
            }
            position += 1 + fields.length;
        }
        throw new AbiMismatchError(`the layout table of the library does not match the wrapper's (value ${index})`);
    }
}

/** The table of the wrapper as a `Layout` (names to offsets). Call it after `checkLayout`. */
export function parseLayout(values: ArrayLike<number>): Layout {
    const layout: Record<string, Record<string, number>> = {};
    let i = 0;
    for (const name of LAYOUT_NAMES) {
        const struct: Record<string, number> = { size: values[i++] };
        for (const field of Object.keys(LAYOUT[name].fields)) struct[field] = values[i++];
        layout[name] = struct;
    }
    return layout as unknown as Layout;
}

/** The status codes of `BCLIBCFFI_Status`. 5 is reserved (the catch-all of the removed v2 API) and never returned. */
export const Status = {
    OK: 0,
    SOLVER_RUNTIME: 1,
    OUT_OF_RANGE: 2,
    ZERO_FINDING: 3,
    INTERCEPTION: 4,
    DOMAIN: 6,
    INVALID_ARGUMENT: 7,
    OUT_OF_BOUNDS: 8,
    LOGIC: 9,
    RUNTIME: 10,
} as const;

const utf8 = new TextDecoder();

/**
 * `fn()`, then `cleanup()` whatever happened. An error of `fn` is never replaced by one of `cleanup` (the secondary error is
 * dropped: it is the first one that explains the failure); after a success the error of `cleanup` is the result.
 */
export function runThenCleanup<T>(fn: () => T, cleanup: () => void): T {
    let result: T;
    try {
        result = fn();
    } catch (error) {
        try {
            cleanup();
        } catch {
            // secondary: the original error is the one to report
        }
        throw error;
    }
    cleanup();
    return result;
}

/** A number as Python's `repr(float)` writes it (`0.0`, `-0.0`, `2500.0`, `2.5e-06`, `-2.5e+17`): for the messages that print one. */
export function pythonFloatRepr(x: number): string {
    if (Number.isNaN(x)) return "nan";
    if (!Number.isFinite(x)) return x < 0 ? "-inf" : "inf";
    if (x === 0) return Object.is(x, -0) ? "-0.0" : "0.0";
    const [mantissa, exponentText] = Math.abs(x).toExponential().split("e"); // the shortest digits that round-trip
    const exponent = Number(exponentText);
    const digits = mantissa.replace(".", "");
    const sign = x < 0 ? "-" : "";
    if (exponent < -4 || exponent >= 16) {
        const head = digits.length > 1 ? `${digits[0]}.${digits.slice(1)}` : digits;
        const abs = Math.abs(exponent);
        return `${sign}${head}e${exponent < 0 ? "-" : "+"}${abs < 10 ? "0" : ""}${abs}`;
    }
    if (exponent < 0) return `${sign}0.${"0".repeat(-exponent - 1)}${digits}`;
    if (digits.length <= exponent + 1) return `${sign}${digits}${"0".repeat(exponent + 1 - digits.length)}.0`;
    return `${sign}${digits.slice(0, exponent + 1)}.${digits.slice(exponent + 1)}`;
}

/**
 * A view of the module's memory and the allocations made in it for one call. The memory is looked at again after
 * every call into the module: it may have grown, and a grown memory detaches the old `ArrayBuffer`.
 */
export class Memory {
    constructor(private readonly ex: BclibcExports) {}

    view(): DataView {
        return new DataView(this.ex.memory.buffer);
    }

    /** Runs `fn` with an arena: what it allocates is freed when it is done, whatever happens. */
    withArena<T>(fn: (arena: Arena) => T): T {
        const arena = new Arena(this.ex);
        return runThenCleanup(() => fn(arena), () => arena.free());
    }
}

export class Arena {
    private readonly pointers: number[] = [];

    constructor(private readonly ex: BclibcExports) {}

    /** `size` zeroed bytes (0 is a null pointer, for an array that is empty). */
    alloc(size: number): number {
        if (size <= 0) return 0;
        const ptr = this.ex.malloc(size);
        if (!ptr) throw new Error(`bclibc: out of memory (${size} bytes)`);
        new Uint8Array(this.ex.memory.buffer, ptr, size).fill(0);
        this.pointers.push(ptr);
        return ptr;
    }

    view(): DataView {
        return new DataView(this.ex.memory.buffer);
    }

    free(): void {
        for (const ptr of this.pointers) this.ex.free(ptr);
        this.pointers.length = 0;
    }
}

/**
 * The load-time checks of the module, before it is used (same order as py_ballisticcalc_ctypes): the version rule, then
 * the layout rule on all `LAYOUT_FIELD_COUNT` values of `BCLIBCFFI_get_layout`. Throws `AbiMismatchError`; returns the
 * layout on success.
 */
export function verifyAbi(ex: BclibcExports): Layout {
    if (typeof ex.BCLIBCFFI_get_version !== "function") {
        throw new AbiMismatchError("the bclibc module has no BCLIBCFFI_get_version: it is not of C ABI v3");
    }
    const versionPtr: number = ex.BCLIBCFFI_get_version();
    const heap = new Uint8Array(ex.memory.buffer);
    let end = versionPtr;
    while (end < heap.length && heap[end] !== 0) end++;
    checkAbiVersion(utf8.decode(heap.subarray(versionPtr, end)));

    if (typeof ex.BCLIBCFFI_get_layout !== "function") {
        throw new AbiMismatchError(
            "the bclibc module has no BCLIBCFFI_get_layout: it is older than C ABI v3 and cannot be used"
        );
    }
    const count: number = ex.BCLIBCFFI_get_layout(0, 0); // the library's table length, always
    const memory = new Memory(ex);
    const values = memory.withArena((arena) => {
        const ptr = arena.alloc(Math.max(count, 1) * 4);
        ex.BCLIBCFFI_get_layout(ptr, count);
        const view = arena.view();
        return Array.from({ length: Math.max(count, 0) }, (_, i) => view.getInt32(ptr + i * 4, true));
    });
    checkLayout(values);
    return parseLayout(values);
}

/**
 * Drops the kind prefix the C++ core puts on some messages ("Value error (X)." gives "X."): the rule of bclibc_ffi.h
 * ("Error messages are verbatim", the `strip_core_decoration` of the Python wrappers). The exact prefix, and the LAST ")"
 * of the message (the text after it is kept), when that ")" is strictly after the prefix; anything else is unchanged.
 */
export function stripCoreDecoration(message: string): string {
    for (const prefix of ["Value error (", "Runtime error ("]) {
        if (message.startsWith(prefix)) {
            const close = message.lastIndexOf(")");
            if (close > prefix.length) return message.slice(prefix.length, close) + message.slice(close + 1);
        }
    }
    return message;
}

/** The most an int32 parameter takes: an index past it is clamped (it must not wrap around to a valid one). */
export const INT32_MAX = 2 ** 31 - 1;

/**
 * An index for an int32 parameter of the library, clamped to +-INT32_MAX (2**32 would be 0 modulo 2**32: a wrap-around
 * would read step 0; INT32_MIN is a value of its own for the library). The library normalises a negative index once.
 * Not an integer (NaN, 1.5) is a TypeError, as Python's `operator.index`; +-Infinity are clamped like any huge index.
 */
export function clampIndex(index: number): number {
    if (typeof index !== "number" || Number.isNaN(index) || (Number.isFinite(index) && !Number.isInteger(index))) {
        throw new TypeError(`an index must be an integer, got ${String(index)}`);
    }
    if (index === Infinity) return INT32_MAX;
    if (index === -Infinity) return -INT32_MAX;
    return index < -INT32_MAX ? -INT32_MAX : Math.min(index, INT32_MAX);
}

/** A value for an int32 parameter that is an enum or a count: it must fit, it is never wrapped (RangeError). */
export function toInt32(name: string, value: number): number {
    if (!Number.isInteger(value) || value < -(2 ** 31) || value > INT32_MAX) {
        throw new RangeError(`${name} ${String(value)} does not fit in a C int32`);
    }
    return value;
}

type TrajectoryDataFactory = (raw: Record<string, unknown>) => unknown;
let trajectoryDataFactory: TrajectoryDataFactory | undefined;

/**
 * `src/trajectory_data.ts` registers how a record of the module becomes a `TrajectoryData` (it imports this module's
 * package, so this module cannot import it back): the last valid point of an `InterceptionError` is made with it.
 */
export function registerTrajectoryDataFactory(factory: TrajectoryDataFactory): void {
    trajectoryDataFactory = factory;
}

/** Reads a `BCLIBCFFI_TrajectoryData` at `at` as the plain object of `_TrajectoryData`. */
export function readTrajRecord(view: DataView, at: number, layout: Layout): _TrajectoryData {
    const t = layout.traj;
    return {
        time: view.getFloat64(at + t.time, true),
        distance_ft: view.getFloat64(at + t.distance_ft, true),
        velocity_fps: view.getFloat64(at + t.velocity_fps, true),
        mach: view.getFloat64(at + t.mach, true),
        height_ft: view.getFloat64(at + t.height_ft, true),
        slant_height_ft: view.getFloat64(at + t.slant_height_ft, true),
        drop_angle_rad: view.getFloat64(at + t.drop_angle_rad, true),
        windage_ft: view.getFloat64(at + t.windage_ft, true),
        windage_angle_rad: view.getFloat64(at + t.windage_angle_rad, true),
        slant_distance_ft: view.getFloat64(at + t.slant_distance_ft, true),
        angle_rad: view.getFloat64(at + t.angle_rad, true),
        density_ratio: view.getFloat64(at + t.density_ratio, true),
        drag: view.getFloat64(at + t.drag, true),
        energy_ft_lb: view.getFloat64(at + t.energy_ft_lb, true),
        ogw_lb: view.getFloat64(at + t.ogw_lb, true),
        flag: view.getInt32(at + t.flag, true) as _TrajectoryData["flag"],
    };
}

/** Reads a `BCLIBCFFI_BaseTrajData` at `at` as the plain object of `_BaseTrajData`. */
export function readBaseTrajRecord(view: DataView, at: number, layout: Layout): _BaseTrajData {
    const b = layout.baseTraj;
    const px = view.getFloat64(at + b.px, true);
    const py = view.getFloat64(at + b.py, true);
    const pz = view.getFloat64(at + b.pz, true);
    const vx = view.getFloat64(at + b.vx, true);
    const vy = view.getFloat64(at + b.vy, true);
    const vz = view.getFloat64(at + b.vz, true);
    return {
        time: view.getFloat64(at + b.time, true),
        px,
        py,
        pz,
        vx,
        vy,
        vz,
        mach: view.getFloat64(at + b.mach, true),
        position: { x: px, y: py, z: pz },
        velocity: { x: vx, y: vy, z: vz },
    };
}

export interface ErrorOptions {
    /**
     * Strip the core's kind prefix from the message: only for the calls of the `BCLIBCFFI_engine_*` operations, as the
     * Python wrappers do (the sequence, interpolation and set-up calls pass the message through unchanged).
     */
    strip?: boolean;
    /** The status the call returned (the same value as `err->code`): used when the struct says otherwise. */
    status?: number;
}

/**
 * The error a call returned, converted to the JavaScript error exposed by this package. The text is the library's, byte
 * for byte (stripped of the core's kind prefix when `strip`); the classes that rebuild a message from their fields
 * (`OutOfRangeError`, `ZeroFindingError`) are built as the Python ones are, with the library's text as their note / reason.
 * A status this table does not know (the reserved 5, a code a newer minor adds) is a plain `Error`, never success.
 */
export function errorFromStatus(view: DataView, errPtr: number, layout: Layout, options: ErrorOptions = {}): Error {
    const e = layout.error;
    const code = options.status ?? view.getInt32(errPtr + e.code, true);
    const bytes = new Uint8Array(view.buffer, view.byteOffset + errPtr + e.message, 512);
    const end = bytes.indexOf(0);
    const raw = utf8.decode(end < 0 ? bytes : bytes.subarray(0, end));
    const message = options.strip ? stripCoreDecoration(raw) : raw;
    const f64 = (offset: number) => view.getFloat64(errPtr + offset, true);

    // The fields of the C++ exception are set on the error (under the names this package always gave them).
    const fields = (error: Error, extra: Record<string, unknown>): Error => {
        Object.assign(error, extra);
        return error;
    };

    switch (code) {
        case Status.OUT_OF_RANGE: {
            const requested = f64(e.f64_0);
            const maxRange = f64(e.f64_1);
            const lookAngle = f64(e.f64_2);
            return fields(
                new Exceptions.OutOfRangeError(UNew.Foot(requested), UNew.Foot(maxRange), UNew.Radian(lookAngle), message),
                { requestedDistanceFt: requested, maxRangeFt: maxRange, lookAngleRad: lookAngle }
            );
        }
        case Status.ZERO_FINDING: {
            const last = f64(e.f64_1);
            return fields(
                new Exceptions.ZeroFindingError(f64(e.f64_0), view.getInt32(errPtr + e.i32_0, true), UNew.Radian(last), message),
                { lastBarrelElevationRad: last }
            );
        }
        case Status.INTERCEPTION: {
            const raw_data = readBaseTrajRecord(view, errPtr + e.raw_data, layout);
            const full_data = readTrajRecord(view, errPtr + e.full_data, layout);
            const full = trajectoryDataFactory ? trajectoryDataFactory(full_data as never) : full_data;
            return new Exceptions.InterceptionError(message, [raw_data, full] as never);
        }
        case Status.SOLVER_RUNTIME:
            return new Exceptions.SolverRuntimeError(message);
        case Status.DOMAIN:
            return new Exceptions.DomainError(message, f64(e.f64_0), f64(e.f64_1));
        case Status.INVALID_ARGUMENT:
            return new Exceptions.InvalidArgumentError(message);
        case Status.OUT_OF_BOUNDS:
            return new Exceptions.OutOfBoundsError(message, f64(e.f64_0), f64(e.f64_1), f64(e.f64_2));
        case Status.LOGIC:
            return new Exceptions.BclibcError(message, "logic", code);
        case Status.RUNTIME:
            return new Exceptions.BclibcError(message, "runtime", code);
        default:
            return new Error(message);
    }
}

/** base64 (what `build/bclibc.js` holds) to bytes. */
export function decodeBase64(base64: string): Uint8Array {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
}
