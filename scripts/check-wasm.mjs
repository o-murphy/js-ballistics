#!/usr/bin/env node
// Verifies the embedded WebAssembly module of bclibc (the pinned submodule build or any other one):
//   node scripts/check-wasm.mjs [build/bclibc.js]
// - the file exists and holds a valid module,
// - it imports nothing (a bare module runs on any WebAssembly host),
// - it exports exactly EXPECTED_FFI_EXPORTS `BCLIBCFFI_*` functions (the flat C ABI v3) plus memory/malloc/free,
// - every `BCLIBCFFI_*` the wrapper (src/wasm/*.ts) uses is exported,
// - BCLIBCFFI_get_version() answers (printed, so the ABI drift of a bclibc `main` build is visible in the log).
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const EXPECTED_FFI_EXPORTS = 45;
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const target = resolve(process.argv[2] ?? join(root, "build", "bclibc.js"));

const fail = (msg) => {
    console.error(`check-wasm: FAILED: ${msg}`);
    process.exit(1);
};

if (!existsSync(target)) fail(`${target} does not exist: the WASM is not built (run \`make build-wasm\`)`);

const { default: base64 } = await import(pathToFileURL(target).href);
if (typeof base64 !== "string" || base64.length === 0) fail(`${target} has no embedded module`);

let mod;
try {
    mod = new WebAssembly.Module(Buffer.from(base64, "base64"));
} catch (e) {
    fail(`the embedded module is not valid WebAssembly: ${e.message}`);
}

const imports = WebAssembly.Module.imports(mod);
if (imports.length !== 0) {
    fail(`the module must import nothing, it imports: ${imports.map((i) => `${i.module}.${i.name}`).join(", ")}`);
}

const exportNames = new Set(WebAssembly.Module.exports(mod).map((e) => e.name));
const ffi = [...exportNames].filter((n) => n.startsWith("BCLIBCFFI_"));
if (ffi.length !== EXPECTED_FFI_EXPORTS) {
    fail(`expected ${EXPECTED_FFI_EXPORTS} BCLIBCFFI_* exports, found ${ffi.length}`);
}
for (const required of ["memory", "malloc", "free"]) {
    if (!exportNames.has(required)) fail(`missing export \`${required}\``);
}

const srcDir = join(root, "src", "wasm");
const used = new Set();
for (const f of readdirSync(srcDir).filter((n) => n.endsWith(".ts"))) {
    for (const m of readFileSync(join(srcDir, f), "utf8").matchAll(/BCLIBCFFI_[a-z0-9_]+(?![a-z0-9_*])/g)) used.add(m[0]);
}
const missing = [...used].filter((n) => !exportNames.has(n));
if (missing.length) fail(`the wrapper uses functions the module does not export: ${missing.join(", ")}`);

const instance = new WebAssembly.Instance(mod, {});
instance.exports._initialize?.();
const ptr = instance.exports.BCLIBCFFI_get_version();
const heap = new Uint8Array(instance.exports.memory.buffer);
let end = ptr;
while (heap[end] !== 0) end++;
const version = new TextDecoder().decode(heap.subarray(ptr, end));

console.log(
    `check-wasm: OK: ${target}: bclibc ${version}, ${ffi.length} BCLIBCFFI_* exports, ${exportNames.size} exports in all, 0 imports`
);
