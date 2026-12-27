### Stable WASM release checklist

#### Core

- [x] WASM engine (bclibc submodule, six integration methods)
- [x] All bindings aligned with bclibc C ABI v3 (engine / TrajSeq handles, 97-value layout table, 45 exports)
- [x] Unit constants, atmosphere and drag-model behaviour aligned with py_ballisticcalc master
- [x] Fix DragModel weight/diameter zero-check (FIXME removed)
- [x] DangerSpace / HitResult.dangerSpace()

#### Tests

- [x] atmosphere
- [x] computer (cant, wind, powder sensitivity, limits)
- [x] danger space → hitresult.test.ts
- [x] coriolis
- [x] incomplete shots
- [x] mbc
- [x] trajectory
- [x] units
- [x] vector
- [x] zero finding
- [x] exceptions (basic + types)
- [x] interpolation (interp.test.js)

#### CI

- [x] Build WASM before tests
- [x] CI fails (not skips) when build/bclibc.js is missing (CI=true)
- [x] WASM module check in CI: 45 BCLIBCFFI_* exports, no imports (scripts/check-wasm.mjs)
- [x] bclibc main drift workflow (non-required)
- [x] wasi-sdk available to build the bare module
- [x] TypeScript type check (tsc --noEmit)
- [x] Bundle verification (WASM inlined, no unresolved @wasm)
- [x] Concurrency group

#### Release pipeline

- [x] Tag-driven release workflow
- [x] Draft release + manual approval (release environment)
- [x] CHANGELOG.md (Keep a Changelog format)

#### Docs

- [x] README: installation (npm/yarn/CDN), API overview, full examples
- [x] index.html browser demo

#### Pending

- [x] Version bump to 4.0.0, CHANGELOG [Unreleased] → [4.0.0] (not tagged, not published)
- [ ] Tag bclibc v3.0.0, bump lib/bclibc to it (the module version check accepts pre-tag builds until then), then tag v4.0.0
- [ ] `Sight` / `Weapon.sight` (py_ballisticcalc has them; js does not — optional, low priority)
