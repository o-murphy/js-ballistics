// Decides whether jest may fall back to the __stubs__/ of the WASM module.
//
// Locally (no `build/bclibc.js`) the stub keeps the pure-TypeScript tests runnable and the WASM tests skip.
// In CI (`CI=true`, which GitHub Actions sets), or with `REQUIRE_WASM=1`, a missing build is an error: a green run must
// not mean "the engine tests were skipped". `ALLOW_WASM_STUB=1` is the explicit opt-out for CI jobs that do not need it.
import { existsSync } from "node:fs";
import { resolve } from "node:path";

const truthy = (v) => v === "1" || v === "true";

/** True when the environment demands the real module (CI, or REQUIRE_WASM). */
export function wasmRequired(env = process.env) {
    if (truthy(env.ALLOW_WASM_STUB)) return false;
    return truthy(env.CI) || truthy(env.REQUIRE_WASM);
}

/** Throws when the WASM is required and `build/bclibc.js` is missing; returns whether it exists. */
export function assertWasmBuilt({ env = process.env, root = process.cwd(), exists = existsSync } = {}) {
    const built = exists(resolve(root, "build/bclibc.js"));
    if (!built && wasmRequired(env)) {
        throw new Error(
            "build/bclibc.js is missing: the WASM module is not built, and CI (or REQUIRE_WASM=1) does not allow " +
                "running the tests against the stub, which would skip every engine test. " +
                "Run `uv run --no-project --with ziglang make build-wasm` first " +
                "(ALLOW_WASM_STUB=1 overrides this)."
        );
    }
    return built;
}
