import { describe, expect, test } from "@jest/globals";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { WASM_AVAILABLE } from "./wasmAvailable";
import { WasmManager } from "../src";
// @ts-expect-error - plain ESM helper without types
import { assertWasmBuilt, wasmRequired } from "../jest.wasm.js";

const WASM_REQUIRED = process.env.CI === "true" || process.env.REQUIRE_WASM === "1";
// shown as skipped (not silently green) when the WASM build is not required
const testIfWasmRequired = WASM_REQUIRED ? test : test.skip;

describe("the WASM build is required in CI", () => {
    test("wasmRequired reads CI / REQUIRE_WASM / ALLOW_WASM_STUB", () => {
        expect(wasmRequired({})).toBe(false);
        expect(wasmRequired({ CI: "true" })).toBe(true);
        expect(wasmRequired({ CI: "1" })).toBe(true);
        expect(wasmRequired({ CI: "false" })).toBe(false);
        expect(wasmRequired({ REQUIRE_WASM: "1" })).toBe(true);
        expect(wasmRequired({ CI: "true", ALLOW_WASM_STUB: "1" })).toBe(false);
    });

    test("a missing build fails loudly in CI and is tolerated locally", () => {
        const missing = () => false;
        expect(() => assertWasmBuilt({ env: { CI: "true" }, exists: missing })).toThrow(/build\/bclibc\.js is missing/);
        expect(() => assertWasmBuilt({ env: { REQUIRE_WASM: "1" }, exists: missing })).toThrow(/not built/);
        expect(assertWasmBuilt({ env: {}, exists: missing })).toBe(false);
        expect(assertWasmBuilt({ env: { CI: "true", ALLOW_WASM_STUB: "1" }, exists: missing })).toBe(false);
        expect(assertWasmBuilt({ env: { CI: "true" }, exists: () => true })).toBe(true);
    });

    testIfWasmRequired("in CI the real module is loaded, not the stub", async () => {
        expect(WASM_AVAILABLE).toBe(true);
        const bclibc = await WasmManager.init();
        expect(bclibc).toBeDefined();
    });

    test("check-wasm.mjs rejects a missing module", () => {
        const r = spawnSync(process.execPath, [resolve("scripts/check-wasm.mjs"), "/nonexistent/bclibc.js"], {
            encoding: "utf8",
        });
        expect(r.status).toBe(1);
        expect(r.stderr).toMatch(/does not exist/);
    });

    const testIfBuilt = WASM_AVAILABLE ? test : test.skip;
    testIfBuilt("check-wasm.mjs accepts the build: 45 exports, no imports", () => {
        const r = spawnSync(process.execPath, [resolve("scripts/check-wasm.mjs")], { encoding: "utf8" });
        expect(r.stderr).toBe("");
        expect(r.status).toBe(0);
        expect(r.stdout).toMatch(/45 BCLIBCFFI_\* exports.*0 imports/);
    });
});
