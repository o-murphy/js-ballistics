/**
 * The load-time rules of the wasm layer (src/wasm/abi.ts), modelled on py_ballisticcalc_ctypes `tests/test_loader.py` and
 * `tests/test_abi_wrapper.py`: the version rule (same MAJOR, library MINOR >= the wrapper's, PATCH ignored) and the layout
 * rule (every one of the 97 values of `BCLIBCFFI_get_layout` equals the wrapper's table). The rules are tested on their own
 * and through fixture modules (fake exports), then against the real module when it is built.
 */

import { describe, test, expect } from "@jest/globals";
import { WasmManager } from "../src/_wasm";
import {
    ABI_VERSION,
    ABI_VERSION_MAJOR,
    ABI_VERSION_MINOR,
    AbiMismatchError,
    EXPECTED_LAYOUT,
    LAYOUT_FIELD_COUNT,
    LAYOUT_STRUCTS,
    Status,
    checkAbiVersion,
    checkLayout,
    layoutIndex,
    parseLayout,
    verifyAbi,
    type BclibcExports,
} from "../src/wasm/abi";
import { instantiate } from "../src/wasm/bclibc";
import { testWasm } from "./wasmAvailable";

// ---- version rule ---------------------------------------------------------------------------------------------------

const ACCEPTED: [string, [number, number]][] = [
    ["3.0.0", [3, 0]],
    ["3.0.7", [3, 0]], // PATCH is ignored
    ["3.9.0", [3, 0]], // a newer minor only adds
    ["3.1.0", [3, 1]],
    ["3.2.5", [3, 1]],
    ["3.0.0-rc1", [3, 0]],
    ["3.0.0-5-gabc1234", [3, 0]], // a describe tail on the ABI version itself
    ["2.2.1-127-g1795b50", [3, 0]], // a pre-tag development build: the previous major plus a describe tail
    ["1.0.0-3-gabc", [3, 0]],
    ["0.1.0-git-1a5b6a1", [3, 0]],
    ["0.1.0-dev", [3, 0]],
    ["", [3, 0]], // no numeric prefix: nothing to conclude from it
    ["dev", [3, 0]],
    ["unknown", [3, 0]],
    ["v3.0.0", [3, 0]], // a leading "v" is not a numeric prefix
    ["1a5b6a1", [3, 0]],
    ["3.0", [3, 0]], // two numbers are not MAJOR.MINOR.PATCH
];
const REJECTED: [string, [number, number]][] = [
    ["4.0.0", [3, 0]], // another major
    ["2.2.1", [3, 0]], // the previous major, tagged: a real v2 library
    ["2.9.9", [3, 0]],
    ["9.0.0-1-gabc", [3, 0]], // a LARGER major with a describe tail is not a pre-tag build
    ["3.0.9", [3, 1]], // the library's minor is lower than the wrapper's
    ["3.1.0", [3, 2]],
    ["2.2.1-g1a5b6a1", [3, 0]], // no commit count: not the shape `git describe` gives
];

describe("ABI version rule", () => {
    test("the wrapper is written for C ABI 3.0", () => {
        expect(ABI_VERSION_MAJOR).toBe(3);
        expect(ABI_VERSION_MINOR).toBe(0);
        expect(ABI_VERSION).toBe("3.0.0");
    });

    test.each(ACCEPTED)("accepts %s for wrapper %j", (version, [major, minor]) => {
        expect(() => checkAbiVersion(version, major, minor)).not.toThrow();
    });

    test.each(REJECTED)("rejects %s for wrapper %j", (version, [major, minor]) => {
        expect(() => checkAbiVersion(version, major, minor)).toThrow(AbiMismatchError);
        expect(() => checkAbiVersion(version, major, minor)).toThrow(version); // says which library was refused
    });

    test("defaults to the wrapper's own version: wrong major, lower minor refused, higher minor accepted", () => {
        expect(() => checkAbiVersion("4.0.0")).toThrow(/not of the C ABI 3/);
        expect(() => checkAbiVersion("2.2.1")).toThrow(/not of the C ABI 3/);
        expect(() => checkAbiVersion("3.1.0")).not.toThrow();
        expect(() => checkAbiVersion("3.0.0")).not.toThrow();
    });

    test("the message of a lower minor says it is older and names both versions", () => {
        expect(() => checkAbiVersion("3.0.9", 3, 1)).toThrow(/3\.0\.9 is older than the C ABI 3\.1/);
    });
});

// ---- layout rule ----------------------------------------------------------------------------------------------------

describe("ABI layout table", () => {
    test("97 values, BCLIBCFFI_LAYOUT_FIELD_COUNT of bclibc_ffi.h", () => {
        expect(LAYOUT_FIELD_COUNT).toBe(97);
        expect(EXPECTED_LAYOUT.length).toBe(97);
    });

    test("the ten structs of the header, in its order, 1 + members values each", () => {
        expect(LAYOUT_STRUCTS).toEqual([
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
        ]);
        // BaseTrajData 1+8, TrajectoryData 1+17, Error 1+10, Config 1+8, Wind 1+4, Shot 1+23, MaxRange 1+2,
        // ZeroPointResult 1+4, ZeroInit 1+7, StepStats 1+4
        const start = [0, 9, 27, 38, 47, 52, 76, 79, 84, 92];
        const names = [
            "baseTraj",
            "traj",
            "error",
            "config",
            "wind",
            "shot",
            "maxRange",
            "zeroPoint",
            "zeroInit",
            "stepStats",
        ] as const;
        names.forEach((n, i) => expect(layoutIndex(n)).toBe(start[i]));
    });

    test("the table of a wasm32 build: sizes of the header's structs", () => {
        const size = (n: Parameters<typeof layoutIndex>[0]) => EXPECTED_LAYOUT[layoutIndex(n)];
        expect(size("baseTraj")).toBe(64);
        expect(size("traj")).toBe(128);
        expect(size("error")).toBe(744);
        expect(size("config")).toBe(56);
        expect(size("wind")).toBe(32);
        expect(size("shot")).toBe(168); // 176 with 8-byte pointers, 168 on wasm32
        expect(size("maxRange")).toBe(16);
        expect(size("zeroPoint")).toBe(144);
        expect(size("zeroInit")).toBe(48);
        expect(size("stepStats")).toBe(16);
    });

    test("the structs of v2 that are gone are not in the table", () => {
        const layout = parseLayout(EXPECTED_LAYOUT) as Record<string, unknown>;
        expect(layout.request).toBeUndefined();
        expect(layout.interception).toBeUndefined();
        expect(layout.baseTrajBuf).toBeUndefined();
        expect((layout.shot as Record<string, unknown>).config).toBeUndefined();
        expect((layout.shot as Record<string, unknown>).method).toBeUndefined();
    });

    test("parseLayout names the offsets", () => {
        const layout = parseLayout(EXPECTED_LAYOUT);
        expect(layout.config.cGravityConstant).toBe(40);
        expect(layout.shot.calc_step).toBe(136);
        expect(layout.shot.winds).toBe(160);
        expect(layout.error.full_data).toBe(616);
        expect(layout.stepStats).toEqual({ size: 16, integration_step_count: 0, accepted: 4, rejected: 8, reserved: 12 });
    });

    test("accepts a matching table", () => {
        expect(() => checkLayout([...EXPECTED_LAYOUT])).not.toThrow();
    });

    test("ignores the values a newer library appends", () => {
        expect(() => checkLayout([...EXPECTED_LAYOUT, 12, 0, 4])).not.toThrow();
    });

    test("a table shorter than 97 is an older library", () => {
        expect(() => checkLayout(EXPECTED_LAYOUT.slice(0, 96))).toThrow(/older/);
        expect(() => checkLayout([])).toThrow(/older/);
    });

    test.each(Array.from({ length: 97 }, (_, i) => i))("a mismatch in value %i is found", (index) => {
        const table = [...EXPECTED_LAYOUT];
        table[index] += 4;
        expect(() => checkLayout(table)).toThrow(AbiMismatchError);
        expect(() => checkLayout(table)).toThrow(/layout of BCLIBCFFI_/);
    });

    test("the error names the struct and the member", () => {
        const table = [...EXPECTED_LAYOUT];
        table[layoutIndex("shot") + 1 + 17] += 8; // calc_step
        expect(() => checkLayout(table)).toThrow(/BCLIBCFFI_Shot.*offset of calc_step.*library 144, wrapper 136/);
        const sized = [...EXPECTED_LAYOUT];
        sized[layoutIndex("error")] = 736;
        expect(() => checkLayout(sized)).toThrow(/BCLIBCFFI_Error.*sizeof.*library 736, wrapper 744/);
    });

    test("a value beyond the count is not compared", () => {
        const table = [...EXPECTED_LAYOUT];
        table[96] += 1;
        expect(() => checkLayout(table, EXPECTED_LAYOUT, 96)).not.toThrow();
    });

    test("the 64-bit table (176-byte Shot) is refused by a wasm32 wrapper", () => {
        const table = [...EXPECTED_LAYOUT];
        table[layoutIndex("shot")] = 176;
        expect(() => checkLayout(table)).toThrow(/BCLIBCFFI_Shot.*sizeof/);
    });
});

// ---- the status codes ------------------------------------------------------------------------------------------------

describe("ABI status codes", () => {
    test("are the ones of BCLIBCFFI_Status: 5 is reserved, GENERIC is gone", () => {
        expect(Status).toEqual({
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
        });
        expect(Object.values(Status)).not.toContain(5);
    });
});

// ---- load-time checks through fixture modules (fake exports) --------------------------------------------------------

/** Fake exports of a module: its memory, the allocator, and the two introspection functions. */
function fakeModule(opts: { version?: string | null; layout?: readonly number[] | null }): BclibcExports {
    const memory = new WebAssembly.Memory({ initial: 1 });
    let top = 1024;
    const bytes = new TextEncoder().encode((opts.version ?? "3.0.0") + "\0");
    new Uint8Array(memory.buffer).set(bytes, 16);
    const ex: BclibcExports = {
        memory,
        malloc: (size: number) => {
            const at = top;
            top += (size + 7) & ~7;
            return at;
        },
        free: () => undefined,
    };
    if (opts.version !== null) ex.BCLIBCFFI_get_version = () => 16;
    if (opts.layout !== null) {
        const table = opts.layout ?? EXPECTED_LAYOUT;
        ex.BCLIBCFFI_get_layout = (out: number, outLen: number) => {
            const view = new DataView(memory.buffer);
            for (let i = 0; i < Math.min(outLen, table.length); i++) view.setInt32(out + i * 4, table[i], true);
            return table.length;
        };
    }
    return ex;
}

describe("verifyAbi on fixture modules", () => {
    test("a module of this ABI passes and its layout is returned", () => {
        const layout = verifyAbi(fakeModule({}));
        expect(layout.shot.size).toBe(168);
        expect(layout.error.size).toBe(744);
    });

    test("a pre-tag development build of the previous major plus a describe tail loads", () => {
        expect(() => verifyAbi(fakeModule({ version: "2.2.1-127-g1795b50" }))).not.toThrow();
    });

    test("a higher minor loads, a lower minor does not (against a wrapper of minor 1)", () => {
        expect(() => verifyAbi(fakeModule({ version: "3.4.0" }))).not.toThrow();
        // the wrapper is 3.0: a library of a lower minor cannot be shown with it, so the rule itself is called
        expect(() => checkAbiVersion("3.0.5", 3, 1)).toThrow(/older/);
    });

    test.each(["4.0.0", "2.2.1", "9.0.0-1-gabc"])("a library of version %s is refused", (version) => {
        expect(() => verifyAbi(fakeModule({ version }))).toThrow(AbiMismatchError);
    });

    test("the version is checked before the layout", () => {
        const wrongBoth = fakeModule({ version: "4.0.0", layout: EXPECTED_LAYOUT.slice(1) });
        expect(() => verifyAbi(wrongBoth)).toThrow(/not of the C ABI 3/);
    });

    test("a layout that differs in any single value is refused", () => {
        for (let i = 0; i < LAYOUT_FIELD_COUNT; i++) {
            const table = [...EXPECTED_LAYOUT];
            table[i] += 4;
            expect(() => verifyAbi(fakeModule({ layout: table }))).toThrow(/layout of BCLIBCFFI_/);
        }
    });

    test("a longer table (newer minor) loads, a shorter one is an older library", () => {
        expect(() => verifyAbi(fakeModule({ layout: [...EXPECTED_LAYOUT, 12, 0, 4, 8] }))).not.toThrow();
        expect(() => verifyAbi(fakeModule({ layout: EXPECTED_LAYOUT.slice(0, 96) }))).toThrow(/older than this wrapper/);
    });

    test("a module without BCLIBCFFI_get_layout or get_version is not of C ABI v3", () => {
        expect(() => verifyAbi(fakeModule({ layout: null }))).toThrow(/no BCLIBCFFI_get_layout/);
        expect(() => verifyAbi(fakeModule({ version: null }))).toThrow(/no BCLIBCFFI_get_version/);
    });
});

// ---- the real module ------------------------------------------------------------------------------------------------

describe("the module of this build", () => {
    testWasm("loads: passes the version and the layout checks", async () => {
        await expect(WasmManager.init()).resolves.toBeDefined();
    });

    testWasm("its BCLIBCFFI_get_layout equals the wrapper's table, all 97 values", async () => {
        const { instance } = await WebAssembly.instantiate(await realBytes(), {});
        const ex = instance.exports as unknown as BclibcExports;
        ex._initialize?.();
        const count = ex.BCLIBCFFI_get_layout(0, 0);
        expect(count).toBe(97);
        const ptr = ex.malloc(count * 4);
        ex.BCLIBCFFI_get_layout(ptr, count);
        const values = Array.from(new Int32Array(ex.memory.buffer, ptr, count));
        expect(values).toEqual([...EXPECTED_LAYOUT]);
        expect(() => verifyAbi(ex)).not.toThrow();
    });

    testWasm("instantiate() refuses a module that is not of the ABI", async () => {
        await expect(instantiate("AGFzbQEAAAA=")).rejects.toThrow(); // an empty wasm module: no exports at all
    });
});

async function realBytes(): Promise<BufferSource> {
    const { default: base64 } = await import("@wasm/bclibc");
    return Uint8Array.from(Buffer.from(base64 as string, "base64"));
}
