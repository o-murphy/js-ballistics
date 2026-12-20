import { existsSync } from "fs";
import { resolve } from "path";

export const WASM_AVAILABLE = existsSync(resolve(process.cwd(), "build/bclibc.js"));

// jest.config.js already refuses to start without the build in CI; this keeps the same rule for a run that
// bypasses the config (a stub run would skip every engine test and still report green).
if (!WASM_AVAILABLE && (process.env.CI === "true" || process.env.REQUIRE_WASM === "1") && process.env.ALLOW_WASM_STUB !== "1") {
    throw new Error("build/bclibc.js is missing: the WASM is not built (CI requires it; run `make build-wasm`)");
}

export const testWasm = WASM_AVAILABLE ? test : test.skip;
export const describeWasm = WASM_AVAILABLE ? describe : describe.skip;
