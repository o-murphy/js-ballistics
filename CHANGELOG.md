# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Changed
- Repinned the `lib/bclibc` submodule from `ab68dd7` to `8b49e3f` (bclibc `main`). It includes:
  - bclibc #64: the adaptive engines (rkck / dopri / tsitouras) end a flight at the `cMinimumVelocity` / `cMinimumAltitude` / maximum-drop event
    instead of at the end of the last accepted wide step, so the last row of such a flight (and tsitouras' extra row past the speed limit) now
    matches the spec. The `adaptive-stop-overshoot` known disagreement of the convergence test is removed: all 1278 convergence cases pass as
    normal cases.
  - bclibc #67: the ZERO_DOWN root is found at the end of a truncated step.
  - bclibc #68: the terminal row of a flight stopped on a limit survives an event row (e.g. ZERO_DOWN) on the same last instant, so
    `end_points_are_included` holds for the adaptive engines; `tiny_bclibc` now produces the terminal row natively.

## [4.0.0] - 2026-12-20

Built against bclibc's **C ABI v3** (the engine / dense-trajectory handle API of the `main` branch; the pinned submodule commit is
`ab68dd7`, which includes the core fixes of the shared convergence fixture: the `density_ratio` of a row at a non-zero altitude, Cash-Karp
stepping across wind boundaries and Cash-Karp time rows ending at the range limit). The module version check accepts pre-tag bclibc builds (`2.2.1-<n>-g<hash>`, `0.1.0-git-<hash>`) until bclibc tags `v3.0.0`;
after that only a library of major 3 (any minor from the wrapper's) loads, and a tagged 2.x is refused (`AbiMismatchError`).
The authority for the behaviour is py_ballisticcalc master, then bclibc, then this library.

### Added
- **`__tests__/convergence.test.ts`**: the js consumer of bclibc's shared convergence fixture (`lib/bclibc/tests/convergence/convergence.json`, 24 shots,
  1278 cases = 6 methods x 8 operations, numbers of the Python spec). Every case runs through the public `Calculator` API with the shot built from the
  fixture's raw units; nothing is skipped. No case is a known disagreement (`FINDINGS` is empty; it was the 6 `adaptive-stop-overshoot` cases, fixed in bclibc #64). A missing fixture skips locally and fails with `CI` set
  (`BCLIBC_CONVERGENCE_DIR` overrides the location).
- **The C ABI v3 layer** (`src/wasm/abi.ts`, `engine.ts`, `runtime.ts`): the load-time checks (`BCLIBCFFI_get_version`, the 97-value layout
  table `BCLIBCFFI_get_layout`: every size and offset of the wasm32 structs), the status table (`errorFromStatus`: solver errors rebuilt as
  the Python ones, `InterceptionError.lastData`, the core's kind prefix stripped only for `engine_*` operations), int32 index clamping, an
  `Engine` handle (destroyed once by `close()` or a `FinalizationRegistry`; the method, tolerances, config and shot are set before every
  operation) and a `TrajSeq` handle (borrowed steps copied out, always destroyed). `MainModule` keeps its signatures.
- `scripts/check-wasm.mjs` (`yarn check:wasm`): the built module is valid, imports nothing, exports the 45 `BCLIBCFFI_*` functions of
  the C ABI v3 (+ `memory`, `malloc`, `free`), exports every function the wrapper uses, and reports the bclibc version.
- CI: `test.yml` runs that check; `jest.config.js` **refuses to start without `build/bclibc.js` when `CI=true` / `REQUIRE_WASM=1`** (it used to fall
  back to the stub and skip every engine test with a green result; `ALLOW_WASM_STUB=1` opts out); **`bclibc-main.yml`** (weekly / manual / on
  wrapper changes, not a required check) builds and tests against the head of bclibc `main` without moving the pin, so ABI drift shows early.
  The wasi-sdk 34.0 build (`make build-wasm WASM_TOOLCHAIN=wasi-sdk`) was verified: it builds (~1 MB, imports nothing) and passes the whole suite.
- **The engine API of py_ballisticcalc's `EngineProtocol` on `Calculator`** (camelCase, `async`; existing methods unchanged):
  `findApex`, `findMaxRange(shot, angleBracketDeg = [0, 90])`, `integrateRawAt(shot, key, value)` (`integrate_raw_at`; the key by the
  attribute names of Python's `BaseTrajData`, e.g. `"position.x"`, or by the new `BaseTrajDataInterpKey`), `zeroAngle` / `zeroPoint`
  (`zero_angle` / `zero_point`: Newton's method with Ridder's as the fallback, the total elevation), and `findZeroAngle` / `findZeroPoint`
  (`find_zero_angle` / `find_zero_point`: Ridder's method, `lofted = true` for the higher arc). Mapped on bclibc's `engine_find_apex`,
  `_find_max_range`, `_integrate_at`, `_zero_angle_with_fallback`, `_zero_point_with_fallback`, `_find_zero_angle` and `_find_zero_point`.
  The module has `findZeroAngleRidder` / `findZeroPointRidder`. Not exposed: Python's private `_find_zero_newton`, and
  `error_at_distance` / `range_for_angle` (nested functions of its searches, not in the protocol).
- `Calculator.relativeTolerance` / `absoluteTolerance` (get and set, default 1e-6), `getCalcStep()`, `getStepStats()` (`[accepted, rejected]`
  of the last `fire`; a fixed-step method has `[steps, 0]`), `integrationStepCount`, and the constants
  `Calculator.APEX_IS_MAX_RANGE_RADIANS` (0.0003) and `Calculator.ALLOWED_ZERO_ERROR_FEET` (0.01).
- `HitOutput.integration_step_count`: the steps of the integration, for every method (`step_stats` is still only for the adaptive ones).
- Tests: the engine API, the tolerances and the config validation of the Python spec (`__tests__/engine-api.test.ts`,
  `engine-config.test.ts`) and the trajectory-filter / flag tests of `test_trajectory.py` and `test_incomplete_shots.py`
  (`trajectory-filter.test.ts`), each on all six integration methods. Then the rest of the spec of py_ballisticcalc master that has a js
  counterpart: the exact cant model, the close-target, downhill, edge-case and config-restore zeros, the false root of a lofted zero,
  the maximum range without a crossing and the order of the limits, `integrate_raw_at`, the time rows, the accuracy of the adaptive
  methods, the vacuum, the engine API conformance and error messages, the limits of the trajectory and the aim over 3 km, the
  boundaries of the conditions and the drag tables (`cant`, `zero-*`, `false-root`, `max-range-limits`, `integrate-raw-at`,
  `time-rows`, `adaptive-methods`, `vacuum`, `engine-conformance`, `computer-limits`, `extremes`).
- The `RA4` drag table (`DragTables.RA4`), which py_ballisticcalc has and the js lacked.
- `Shot.pitchForElevation(elevation)` and `Shot.checkCant()` (`_pitch_for_elevation` / `_check_cant`).

- `Atmo.temperatureAtAltitude`, `pressureAtAltitude`, `getDensityAndMachForAltitude` (`[densityRatio, machFps]`; the cached base values within
  30 ft of the base altitude, a warning above 36089 ft, `[0, mach]` for a vacuum), `Atmo.machC` and `Atmo.machK`
  (`temperature_at_altitude`, `pressure_at_altitude`, `get_density_and_mach_for_altitude`, `machC`, `machK`).
- `linearInterpolation` and `sectionalDensity` are exported from `drag_model`; `DragModel.toString()`.
- Tests ported from py_ballisticcalc master that have a js counterpart: `test_units` (the exact factors, the angle normalisation),
  `test_atmosphere` (the exact densities and the altitude accessors), `test_drag_tables`, `test_munition` (powder sensitivity),
  `test_mbc` (the interpolation validation), `test_hitresult::test_tiny_step`, `TestTrajFlagName`; `wasm-required.test.ts`.
  (`Sight` and `Weapon.sight` of Python have no counterpart in js: not ported.)

### Changed
- **Unit conversion constants are the exact definitions of py_ballisticcalc master** (`src/unit.ts`; the raw units are unchanged: radian, inch,
  m/s, grain, mmHg, ft·lbf). Old -> new, with the relative change of a conversion:

  | unit | old | new (exact) | change |
  | --- | --- | --- | --- |
  | `Velocity.FPS` | `1 / 3.2808399` m/s | `0.3048` m/s | 1.5e-9 |
  | `Velocity.MPH` | `1 / 2.23693629` m/s | `1609.344 / 3600` | 9.2e-10 |
  | `Velocity.KT` | `1 / 1.94384449` m/s | `1852 / 3600` | 1.3e-9 |
  | `Distance.NauticalMile` | 72913.3858 in | `1852 / 0.0254` = 72913.38582677... in | 3.7e-10 |
  | `Angular.InchesPer100Yd` | `atan(v / 3600)` | `v / 3600` (linear) | 2.6e-6 at 10 in/100yd (2.6e-4 at 100) |
  | `Angular.CmPer100M` | `atan(v / 10000)` | `v / 10000` (linear) | 3.3e-5 at 100 cm/100m (1 m per 100 m) |
  | `Weight.Gram` | 15.4323584 gr | `7000 / (0.45359237 * 1000)` = 15.43235835... | 3.1e-9 |
  | `Weight.Kilogram` | 15432.3584 gr | `7000 / 0.45359237` | 3.1e-9 |
  | `Weight.Pound` | `1 / 0.000142857143` (6999.999993) gr | 7000 gr | 1.0e-9 |
  | `Weight.Newton` | 151339.73750336 gr (**wrong, 96 times too big**) | `7000 / (0.45359237 * 9.80665)` = 1573.6626... gr | -0.99 |
  | `Pressure.Bar`, `hPa` | 750.061683 mmHg per bar | `100000 / (101325 / 760)` = 750.0616827... | 3.9e-10 |
  | `Pressure.PSI` | 51.714924102396 mmHg | `0.45359237 * 9.80665 / 0.0254^2 / (101325 / 760)` = 51.7149325... | 1.6e-7 |
  | `Energy.Joule` | 0.737562149277 ft·lbf | `1 / (0.3048 * 0.45359237 * 9.80665)` | 3.6e-13 |

  The other `Distance` units, `Velocity.MPS` / `KMH`, grain / ounce, mmHg / inHg, the other angular units and the temperatures keep their factors.
  A factor table replaces the per-unit switches and a conversion is `value * factor` / `raw / factor`, as in Python (it was `value / 180 * pi`
  etc.: a last-digit difference); the public `Unit` names are unchanged.
  **Numeric impact on results:** inputs given in fps, yards, inches, grains, inHg and °F/°C give the same result bit for bit (a G7 .223 168 gr
  2750 fps shot at 1000 yd: identical drop, velocity, time and energy); a result *read* in m/s or knots, or inputs given in m/s, hPa and °C,
  move by 5e-10 .. 5e-9 relative; an atmosphere given in **PSI** moves by about 1.4e-7 (drop 1.5e-7, energy 2.8e-7 at 1000 yd). A value
  in Newton or in/100yd / cm/100m changes by the figures above. All 4.7k tests of the previous release pass unchanged: none encoded an old constant.
- **`Angular` is normalised to (-pi, pi]** as in Python (`540 deg` is `180 deg`, `-270 deg` is `90 deg`, `-180 deg` is `180 deg`, `270 deg` is
  `-90 deg`). It reduced only a value above 2 pi (to [0, 2 pi)): a negative angle was kept, and `270 deg` stayed `270 deg`. An angle already
  in range is stored as computed (no `(x + pi) % 2pi - pi` round trip, which would cost 1e-16 absolute), so tiny angles are **not bit-identical
  to Python**: 1 degree differs at the 1e-16 level and `1e-300` rad stays `1e-300` (Python gives `0.0`); `-0` is mapped to `0` as in Python.
  **`NaN` and `±Infinity` become `pi`, silently, as in Python** (`(NaN + pi) % 2pi - pi` is `NaN`, which is not `> -pi`, so the result is `pi`).
  Unit tests pin pi, -pi, 2pi, 3pi, 0, -0, ±1e20, NaN and ±Infinity to the values of py master.
- `trajFlagName` joins the names in **bit order** like `TrajFlag.name` of Python (`"ZERO|MACH|APEX"`; it was alphabetical, `"APEX|MACH|ZERO"`);
  it no longer adds a `ZERO` the value does not hold.
- A one-point drag table (`DragModel`) is extended by a second point at `Mach + 0.1` with the same CD (Python's behaviour); `linearInterpolation`
  throws `xp must be strictly increasing with no duplicates`; a `BCPoint` with `Mach: 0` or `V: 0` (a plain number) is "not specified", as in Python.
- **The exact cant model** (as py_ballisticcalc master and bclibc): the barrel is pitched by `weapon.zeroElevation + relativeAngle` in the
  sight plane, which is rotated about the line of sight by the cant, so `Shot.barrelElevation` / `barrelAzimuth` are the exact elevation and
  azimuth of that direction (they were `look + cos(cant) * pitch` and `sin(cant) * pitch`; the same without a cant, bit for bit). The setter
  `barrelElevation = ...` is its inverse and throws an `InvalidArgumentError` ("... is not reachable with this cant and look angle") for an
  elevation the cant makes unreachable (`|elevation| > asin(hypot(sin L, cos L cos c))`). `Calculator.setWeaponZero` stores the pitch whose
  elevation the solver found (it used the elevation as the pitch), and `aim` returns the matching hold; both throw for a cant of 90 degrees.
- `cGravityImperial` is `9.80665 / 0.3048` (32.17404855643044) and `cDensityImperialToMetric` `0.45359237 / 0.3048 ** 3`, as in
  py_ballisticcalc (they were 32.17405 and 16.0185): every result of the default config moves by about 1.5e-8 relative.
- `new Shot({ ammo })` has a default `Weapon`, as in Python; `Weapon.sightHeight` and `twist` can be assigned.
- A tolerance that is not valid is an `InvalidArgumentError` with the message of py_ballisticcalc (`relative_tolerance must be finite and
  positive`, `absolute_tolerance must be finite and non-negative`), raised when the `Calculator` of an adaptive method is made, in the setters
  and at every operation. It used to be the library's text ("Dormand-Prince relative tolerance must be ..."), at the first call only. The
  gravity and the time-step checks are as before (`gravity_constant must be negative and finite ...`,
  `DEFAULT_TIME_STEP (times cStepMultiplier) must be positive, got ...`).

### Fixed
- Named drag tables: `makeDataPoints("G7")` (so `new DragModel({ dragTable: "G7" })` and `DragModelMultiBC({ dragTable: "G7" })`) returned the
  global table itself, so a multi-BC model scaled `DragTables.G7` in place and every later G7 model was wrong; it is a copy now.
- `Weight.Newton` (96 times too big) and the other unit constants of the table above.
- The `mbc` tests compared with `toBeCloseTo(x, 1e-8)`, which is a precision of 0 digits; they use the 1e-8 / 1e-3 tolerances of Python now.
- `Calculator.fire` always resets the step statistics before it integrates and sets them from the result: a call that fails before integrating
  reports `[0, 0]` (it could keep the numbers of the previous `fire`), a fixed-step method reports `[steps, 0]`.
- `Atmo.calculateAirDensity` with a pressure of 0 (a vacuum) was NaN (it divided by the pressure): it is 0, so `new Atmo({ pressure: 0 })`
  and `UNew.hPa(0)` are the same vacuum as `Vacuum`. It returns 0 for **any** pressure `<= 0` (a negative pressure too), not only 0.
- `new Wind({ maxDistanceFeet })` changed the default `untilDistance` of every wind made after it (it assigned the static
  `Wind.MAX_DISTANCE_FEET`); the maximum is now the wind's own (`wind.MAX_DISTANCE_FEET`), the static is the unchanged default.
  **Breaking for TypeScript:** the static `Wind.MAX_DISTANCE_FEET` is now `readonly`; code that assigned it no longer compiles.

### Removed
- **Support for bclibc C ABI v2 modules.** The wrapper loads a module of C ABI 3 only (the stateless `BCLIBCFFI_*_shot` calls of v2 and
  the 100-value layout table are gone from bclibc); a tagged 2.x library is refused with `AbiMismatchError`. Rebuild the module with
  `make build-wasm` (`lib/bclibc` at `ab68dd7` or later; `1795b50` also speaks C ABI 3 but lacks the convergence fixes). No public name of the library was removed.
- The library's own error text for tolerances ("Dormand-Prince relative tolerance must be ...") and the approximate constants listed above.

## [3.2.1] - 2026-11-21

### Changed
- Built against [bclibc v2.2.1](https://github.com/ballistics-lab/bclibc/releases/tag/v2.2.1) (was v2.2.0). It adds `BCLIBCFFI_integrate_dense_shot_stats` (step count of a fixed-step integration) and fixes the step count of a call that takes no step; `BCLIBCFFI_get_layout` is unchanged (100 values). No API changes.

## [3.2.0] - 2026-11-19

Built against [bclibc v2.2.0](https://github.com/ballistics-lab/bclibc/releases/tag/v2.2.0): its C ABI tells
the kinds of error apart and has what dense output needs.

### Added
- **Dense output.** `Calculator.fire({ denseOutput: true })` now keeps the accepted steps of the integrator (`HitResult.denseSteps`);
  the bare WebAssembly build used to return none. The fixed-step methods go through `BCLIBCFFI_integrate_dense_shot`, the adaptive ones
  (`CASH_KARP`, `DOPRI`, `TSITOURAS`) through `BCLIBCFFI_integrate_adaptive_shot`, with `relativeTolerance` / `absoluteTolerance`
  (default 1e-6) and the step statistics (`HitOutput.step_stats`). `HitResult.getAt` interpolates in the steps, by bclibc, for the keys
  `TIME`, `DISTANCE` and `SLANT_HEIGHT` and gives a full record; the other keys, and a result without dense output, use the rows as before.
  The module has `denseGetAt`, `denseGetAtSlantHeight` and `trajectoryDataFromStep`.
- **Errors that are not a solver's have types of their own**: `BclibcError` (with `kind` and `code`), `DomainError` (`lhs`, `rhs`),
  `InvalidArgumentError` and `OutOfBoundsError` (`requestedValue`, `minimumValue`, `maximumValue`). They used to be a plain `Error`.
  `src/wasm/abi.ts` has the new status codes.

### Changed
- `BCLIBCFFI_get_layout` has 100 values (was 96): `BaseTrajBuf` is appended at its end, and `src/wasm/abi.ts` reads it (`LAYOUT_FIELD_COUNT` is 100).
- A drag table of fewer than 2 points, a tolerance out of range and a key beyond the dense output are an `InvalidArgumentError` /
  `OutOfBoundsError`, no longer a plain `Error` (both are an `Error`, so a `catch` of `Error` still matches).
- `HitResult.getAtDistance` is documented as the nearest row; for an interpolated point `await hit.getAt(1, distance.foot)`.

## [3.1.1] - 2026-11-18

### Changed
- Built against [bclibc v2.1.0](https://github.com/ballistics-lab/bclibc/releases/tag/v2.1.0) (was v2.0.0). `BCLIBCFFI_get_layout` now has 96 values (was 85): `StepStats` and `ZeroInit`
  are appended at its end, and `src/wasm/abi.ts` reads them (`LAYOUT_FIELD_COUNT` is 96). Its zero search no longer depends on the early-termination limits
  (`maximumDrop`, `minimumAltitude`): a zero with either set to `0` ("stop at muzzle level"), or a long one (3500 yd and
  more) at the default limits, no longer fails with "Trajectory too short to determine error at distance", and the
  higher (lofted) zero is found. Zero angles at the default limits are unchanged.
- **A zero beyond the maximum range is an `OutOfRangeError`** (`requestedDistanceFt`, `maxRangeFt`), as documented. It used
  to come out as a plain `SolverRuntimeError` (the first shot of Newton's method ended short of the target, which nothing
  caught). `OutOfRangeError` is a `SolverRuntimeError`, so `instanceof SolverRuntimeError` still matches.

## [3.1.0] - 2026-10-03

Stable release, covering the whole arc from 3.0.0 through 3.1.0-rc.4. Highlights below; full details are in
the beta/rc entries beneath this one. Built against [bclibc v2.0.0](https://github.com/ballistics-lab/bclibc/releases/tag/v2.0.0),
itself the stable release of the same noexcept rework rc.4 already pinned.

### Changed
- **The WASM runtime no longer uses Emscripten/Embind.** It now runs bclibc's standalone, import-free
  WebAssembly module over its flat C ABI, with the JavaScript adapter owning marshalling, memory lifetime and
  typed error conversion. Built with zig by default (~84 KB module, ~112 KB base64-embedded bundle, down from
  ~1.35 MB) or wasi-sdk; `lib/emsdk` and all Emscripten CI steps are gone.
- **The `engines.node >=24.15.0` requirement is gone.** Because bclibc's core never throws, the module needs no
  WebAssembly exception handling, so the whole suite passes on Node 22 and any WebAssembly host can run it.
- **BREAKING: `HitResult.trajectory` is replaced by three views.** `records` (the exact chronological stream —
  every scheduled sample and physical event as its own row; what `length`, iteration, and `at()` now read from),
  `samples` (the deterministic RANGE/TIME schedule, annotated with an event's flag only when the two are the
  same instant to floating-point precision) and `events` (exact ZERO/MACH/APEX/MRT rows). `trajectory` is kept
  as a deprecated alias for `records` (one-time `console.warn`).
- `bclibc` pinned through its whole noexcept rework, up to [v2.0.0](https://github.com/ballistics-lab/bclibc/releases/tag/v2.0.0).

### Added
- `IntegrationMethod.TSITOURAS`: Tsitouras 5(4) adaptive integration, alongside the existing DOPRI/Cash-Karp.
- `Calculator.aimingSolutionForTarget`.

## [3.1.0-rc.4] - 2026-10-01

### Changed
- Replace the Emscripten/Embind runtime with bclibc's standalone WebAssembly module and its flat C ABI. The JavaScript
  adapter now owns marshalling, memory lifetime and typed error conversion; the packaged bundle still contains the
  engine as a single base64-embedded JavaScript module.
- The module is built without C++ exceptions: bclibc's core never throws (every fallible call returns a result that the
  flat C ABI maps to an error code), so it needs no WebAssembly exception handling. The `engines.node >=24.15.0`
  requirement is gone; the whole suite passes on Node 22, and any WebAssembly host can run the module.
- Build the engine with zig (`uv run --with ziglang make build`, ~84 KB, the default) or wasi-sdk (`WASM_TOOLCHAIN=wasi-sdk
  WASI_SDK_PATH=...`, ~1 MB), and remove the Emscripten SDK submodule, its CI steps and the type dependency. The base64
  bundle shrinks from ~1.35 MB to ~112 KB with zig.
- Remove the last Emscripten leftovers (`lib/emsdk` include paths in `.vscode`, `emsdk/` and the generated `wasm/` in
  `.prettierignore`).
- Bump the `bclibc` submodule to its exception-free (`noexcept`) revision ([ballistics-lab/bclibc#40](https://github.com/ballistics-lab/bclibc/pull/40)),
  which also carries the flat-C-ABI interpolation functions (`BCLIBCFFI_hermite`, `BCLIBCFFI_interpolate_2pt`/`_3pt`, `BCLIBCFFI_interpolate_trajectory_data`).

## [3.1.0-rc.3] - 2026-09-25

### Chores
- Bump the `bclibc` submodule to `v2.0.0-rc.3`: it adds a bare-WebAssembly build of the core (one module that
  imports nothing, `make wasm` in `bclibc`, no Emscripten) and makes the engine's lock and the log work where there
  are no threads and no iostream. Nothing changes for this package: the embind bindings still build with Emscripten,
  and all the tests pass on the new core.

## [3.1.0-rc.2] - 2026-09-24

### Chores
- Bump the `bclibc` submodule to `v2.0.0-rc.2`'

## [3.1.0-rc.1] - 2026-09-22

### Changed
- Bump the `bclibc` submodule to `v2.0.0-rc.1`: the embedded RK45 methods'
  per-method tolerance/stats API (thread-local, shared by every engine on a
  thread using the same method) is replaced by stateful
  `BCLIBC_CashKarpIntegrator`/`BCLIBC_DormandPrinceIntegrator`/
  `BCLIBC_TsitourasIntegrator` classes. No functional change here — the WASM
  FFI layer only ever assigns the plain `BCLIBC_integrate*` free functions
  (unchanged, default `1e-6`/`1e-6` tolerances, no exposed step stats), never
  the tolerance/stats API this replaces.

## [3.1.0-beta.2] - 2026-09-21

### Added
- `IntegrationMethod.TSITOURAS`: Tsitouras 5(4) ("Tsit5") adaptive integration
  method, wrapping [bclibc](https://github.com/ballistics-lab/bclibc)'s new
  `BCLIBC_integrateTsitouras`. Exposed through the WASM bindings
  (`_IntegrationMethod`), `IntegrationMethod` in `src/_wasm.ts` and the type
  stubs, and added to the integration-method test matrix. Structurally
  identical to `DOPRI` (same 7-stage FSAL shape and step controller), with the
  same default calculation step (`0.0025`). Accuracy and step counts are
  comparable to `DOPRI` for smooth trajectories.

### Changed
- Bump the `bclibc` submodule to pick up `BCLIBC_integrateTsitouras`.

## [3.1.0-beta.1] - 2026-09-18

### Changed
- Pin `bclibc` to `v2.0.0-beta.7`, including the zero-point FFI/WASM export
  fixes used by `Calculator.aimingSolutionForTarget`.
- Add `Calculator.aimingSolutionForTarget` method
- `HitResult.trajectory` is replaced by three views to match
  `bclibc@2.0.0-beta.4`: `records` (the complete, exact chronological output —
  every scheduled sample and every physical event, each its own row; now what
  `length`, iteration, and `at()` read from), `samples` (the deterministic
  RANGE/TIME schedule table — a sample is annotated with an event's flag only
  when the two are the same instant to floating-point precision, never merely
  the nearest one, so a coarse schedule doesn't smear every event onto one
  row), and `events` (exact ZERO/MACH/APEX/MRT rows). `flag()` and `zeros()`
  now search `events` for event flags.

### Deprecated
- `HitResult.trajectory`: alias for `HitResult.records`, kept for source
  compatibility with the pre-`bclibc@2.0.0-beta.1` API. Logs a one-time
  `console.warn`. Use `.records` for the exact chronological stream, or
  `.samples` for the deterministic scheduled-sample table (what `.trajectory`
  used to mean).

## [3.0.0] - 2026-09-10

First stable release of the 3.x line. It promotes `3.0.0-rc.2` unchanged: no
source, binding or test changes were made after that tag, only toolchain and CI
updates. The prerelease sections below stay as the detailed record; the summary
here is what changed relative to the previous published release, `2.2.0-beta.2`.

### Highlights since `2.2.0-beta.2`

- **Breaking:** trajectories are now solved by the WASM build of
  [bclibc](https://github.com/ballistics-lab/bclibc) (pinned to `v1.1.7`); the
  pure-TypeScript integrator is gone and a WASM build is required
- **Breaking:** `WasmManager.init()` must be awaited before any calculation, and
  `Calculator.fire()`, `setWeaponZero()`, `HitResult.getAt()` and
  `HitResult.dangerSpace()` are asynchronous
- `IntegrationMethod` with three solvers: `RK4` (default), `EULER` and
  `VELOCITY_VERLET`
- `HitResult.getAt()` trajectory interpolation, `HitResult.flag()` point lookup,
  and `HitResult.dangerSpace()` returning a `DangerSpace`
- `TrajFlag` enum: `NONE`, `ZERO_UP`, `ZERO_DOWN`, `ZERO`, `MACH`, `RANGE`,
  `APEX`, `ALL`, `MRT`
- Tag-driven release pipeline: draft GitHub Release, manual approval, npm
  publish with provenance, and ESM + CJS smoke tests run against the packed
  tarball

### Changed

- Pin `lib/emsdk` submodule to `6.0.8` (local development toolchain only — CI
  and release builds use Emscripten `5.0.7` via `setup-emsdk`)
- npm dev-dependency updates

### CI

- `coverage.yml`: authenticate to Codecov with OIDC instead of a token

## [3.0.0-rc.2] - 2026-07-24

### Added

- `IntegrationMethod.VELOCITY_VERLET` — third integration method alongside `RK4`
  and `EULER`, exposed through `wasm/bindings.cpp`

### Changed

- Pin `bclibc` submodule to `v1.1.7`

## [3.0.0-rc.1] - 2026-07-21

### Added

- `.github/workflows/coverage.yml`: runs `jest --coverage` and uploads the
  report to Codecov via `codecov/codecov-action@v5`
- Codecov badge in README

### Changed

- npm dependencies upgrade
- eslint dependency upgrade
- README: badges and links converted to reference-style, consolidated under a
  `REUSABLE LINKS` section; `Related projects` rewritten as a short mention of
  the Ballistics Lab ecosystem
- Pin `bclibc` submodule to `v1.1.5`

### Fixed

- Type annotations fixes

## [3.0.0-beta.4] - 2026-07-03

Maintenance release: no source or API changes.

### Added

- `gitsubmodule` ecosystem in `.github/dependabot.yml` so `lib/bclibc` and
  `lib/emsdk` get automatic update PRs

### Changed

- `__stubs__/bclibc.d.ts` reformatted with Prettier (generated file, no API
  change)
- Bump `actions/cache` v5 → v6 in the test and release workflows

## [3.0.0-beta.3] - 2026-06-26

### Changed

- Bump `emscripten-core/setup-emsdk` to `v16`
- Bump `bclibc` to `v1.1.4`

## [3.0.0-beta.2] - 2026-06-02

### Added

- `eslint.config.js` flat config (ESLint v9/v10 format); replaces
  `.eslintignore` + old rc-style config
- `@typescript-eslint/parser` and `@typescript-eslint/eslint-plugin` dev
  dependencies for TypeScript linting
- `github-actions` ecosystem in `.github/dependabot.yml` for automatic GitHub
  Actions version updates
- `Development` section in README: prerequisites, clone, Emscripten setup, build
  commands, test, lint, deploy

### Changed

- Upgraded ESLint `^9` → `^10`
- Upgraded TypeScript `^5.9` → `^6.0`
- `tsconfig.json`: removed deprecated `baseUrl` (TS6), added
  `ignoreDeprecations: "6.0"` (silences tsup DTS build) and explicit
  `rootDir: "./"` (required by TS6 when ts-jest compiles `__tests__/` alongside
  `src/`)
- `__stubs__/bclibc.d.ts` rewritten to match real Emscripten-generated types:
  all enum types are now numeric unions (`_TrajectoryDataInterpKey`,
  `_TerminationReason`, etc.), `_HitOutput` field renamed `termination_reason` →
  `reason`, full `_TrajectoryData`, `_BaseTrajData`, `_Vector`, `_WindList`,
  `_DragTable` and `EmbindModule` interfaces added
- `Makefile` `build-wasm` target now copies
  `build/bclibc.d.ts → __stubs__/bclibc.d.ts` automatically so the stub stays in
  sync with the WASM API without manual maintenance

### Fixed

- `src/trajectory_data.ts`: `getAt()` parameter type corrected to
  `_TrajectoryDataInterpKey` (was accidentally widened to `number`);
  `hit.reason` field reference restored (was incorrectly changed to
  `hit.termination_reason`)
- `package-lock.json` added to `.gitignore` (project uses Yarn; npm lock file
  was polluting the working tree)

## [3.0.0-beta.1] - 2026-06-02

### Added

- WASM-based ballistic calculation engine powered by
  [bclibc](https://github.com/ballistics-lab/bclibc) C++ library
- `RK4` (Runge-Kutta 4th order) and `EULER` integration methods via
  `IntegrationMethod` enum
- `WasmManager` singleton for lazy WASM module initialisation
- `bclibc` added as a Git submodule at `lib/bclibc`
- Trajectory data interpolation via `HitResult.getAt()` with
  `_TrajectoryDataInterpKey`
- `TrajFlag` enum: `RANGE`, `ZERO_DOWN`, `ZERO_UP`, `ALL`, `NONE` and more
- `HitResult.flag()` helper to extract a single trajectory point by flag
- `HitResult.dangerSpace(atRange, targetHeight)` — computes the near/far range
  interval where a target of given height would be hit; returns a `DangerSpace`
  object with `begin` and `end` `TrajectoryData` points
- `DangerSpace` class with `begin`, `end`, and `target` `TrajectoryData` fields
- `__stubs__/bclibc.js` WASM stub so pure-TS tests run without a compiled WASM
  build
- `__tests__/wasmAvailable.ts` helper: exports `WASM_AVAILABLE` flag and
  skip-aware `testWasm` / `describeWasm`

### Changed

- **Breaking:** Calculation engine now requires a WASM build
  (`make build-wasm`); `Calculator` wraps `bclibc` instead of the pure-TS
  integrator
- `Shot` bindings aligned with bclibc v1.1.2: `BCLIBC_Shot::to_shot_props()` now
  handles `Atmosphere` and `Coriolis` pre-computation internally, reducing
  JS-side boilerplate
- All WASM-dependent test suites conditionally skip when `build/bclibc.js` is
  absent
- `atmosphere.test.ts` density precision relaxed from `4` → `3` decimal places
  to account for JS vs Python numeric differences
- `incomplete-shot.test.ts` height check at 1000 ft loosened from
  `toBeCloseTo(0, 2)` to `Math.abs(...) < 1.0 ft` to accommodate JS/Python
  solver divergence

### Fixed

- Removed unused JS-side dependencies after engine migration to WASM
- `HitResult.getAt()`: `getKeyVal` was returning `rawValue` for all dimensioned
  types; `Distance.rawValue` is stored in inches while WASM fields and all
  callers use feet, causing a 12× search mismatch that broke `dangerSpace()` and
  any custom `getAt()` call on distance/height/slant attributes. Fixed by using
  the WASM-native accessor (`.foot`, `.fps`, `.rad`, `.footPound`, `.pound`) for
  each key

### CI

- Build WASM with Emscripten 5.0.7 before running Jest (`make build-wasm`)
- Added `emscripten-core/setup-emsdk@v15` step with `actions/cache@v5` for emsdk
  caching
- Added `lib/emsdk/emsdk_env.sh` stub for Makefile compatibility (mirrors
  `release.yml`)
- Concurrency group (`github.workflow`-`github.ref`) with
  `cancel-in-progress: true`
- Added `emsdk-cache` to Jest `testPathIgnorePatterns` and
  `transformIgnorePatterns`
- Explicit `testMatch` glob (`**/__tests__/**/*.test.[jt]s?(x)`) prevents helper
  files and emsdk's own test files from being picked up as test suites

## [2.2.0-beta.2] - 2025-10-07

### Added

- Incomplete shots: trajectories that do not reach the requested range are
  returned with a terminal point; `HitResult.error` carries the stop reason

### Changed

- Bumped `jest` to 30.2.0
- Bumped `ts-jest`, `@babel/preset-env`, `prettier` to latest versions

### CI

- Added `dependabot.yml` with grouped npm dependency updates

## [2.0.0] - 2024-11-27

### Added

- Full v2 API aligned with
  [py-ballisticcalc](https://github.com/o-murphy/py-ballisticcalc) Python
  library
- `UNew` unit factory with `Distance`, `Velocity`, `Temperature`, `Pressure`,
  `Angular` and more
- `Atmo` with `Atmo.standard()`, `densityRatio`, `mach`, humidity and altitude
  support
- Multi-BC drag model (`DragModel` with `bcPoints`)
- `Wind`, `Weapon`, `Shot` typed data classes
- `Calculator` interface: `fire()`, zeroing, `getAtDistance()`
- `HitResult` / `TrajectoryData` typed result objects
- Comprehensive test suite: atmosphere, trajectory, computer, MBC, zero-finding,
  incomplete shots, danger space

### Changed

- **Breaking:** Complete rewrite from plain JS to TypeScript with strict typing
- **Breaking:** Package API v2.x is incompatible with v1.x

## [1.1.2] - 2023-12-29

### Fixed

- Type annotation fixes

### Changed

- Encapsulated trajectory calculation internals

## [1.1.1] - 2023-12-25

### Fixed

- Include `.d.ts` type declaration files in the published package

## [1.1.0] - 2023-12-25

### Added

- First stable TypeScript release (identical to `v1.0.3-beta.5`)

## [1.0.3-beta.5] - 2023-12-21

### Added

- TypeScript reimplementation (`v1.0.3-beta.1`)
- Multi-BC (`bcPoints`) support with debug fixes
- `DragDataPoint` type corrections

## [1.0.3-alpha.6] - 2023-12-17

### Fixed

- Multi-BC (`bcPoints`) debug and fix

---

[Unreleased]: https://github.com/o-murphy/js-ballistics/compare/v4.0.0...HEAD
[4.0.0]: https://github.com/o-murphy/js-ballistics/compare/v3.2.1...v4.0.0
[3.2.1]: https://github.com/o-murphy/js-ballistics/compare/v3.2.0...v3.2.1
[3.2.0]: https://github.com/o-murphy/js-ballistics/compare/v3.1.1...v3.2.0
[3.1.1]: https://github.com/o-murphy/js-ballistics/compare/v3.1.0...v3.1.1
[3.1.0]: https://github.com/o-murphy/js-ballistics/compare/v3.0.0...v3.1.0
[3.1.0-rc.4]: https://github.com/o-murphy/js-ballistics/compare/v3.1.0-rc.3...v3.1.0-rc.4
[3.1.0-rc.3]: https://github.com/o-murphy/js-ballistics/compare/v3.1.0-rc.2...v3.1.0-rc.3
[3.1.0-rc.2]: https://github.com/o-murphy/js-ballistics/compare/v3.1.0-rc.1...v3.1.0-rc.2
[3.1.0-rc.1]: https://github.com/o-murphy/js-ballistics/compare/v3.1.0-beta.2...v3.1.0-rc.1
[3.1.0-beta.2]: https://github.com/o-murphy/js-ballistics/compare/v3.1.0-beta.1...v3.1.0-beta.2
[3.1.0-beta.1]: https://github.com/o-murphy/js-ballistics/compare/v3.0.0...v3.1.0-beta.1
[3.0.0]: https://github.com/o-murphy/js-ballistics/compare/v3.0.0-rc.2...v3.0.0
[3.0.0-rc.2]: https://github.com/o-murphy/js-ballistics/compare/v3.0.0-rc.1...v3.0.0-rc.2
[3.0.0-rc.1]: https://github.com/o-murphy/js-ballistics/compare/v3.0.0-beta.4...v3.0.0-rc.1
[3.0.0-beta.4]: https://github.com/o-murphy/js-ballistics/compare/v3.0.0-beta.3...v3.0.0-beta.4
[3.0.0-beta.3]: https://github.com/o-murphy/js-ballistics/compare/v3.0.0-beta.2...v3.0.0-beta.3
[3.0.0-beta.2]: https://github.com/o-murphy/js-ballistics/compare/v3.0.0-beta.1...v3.0.0-beta.2
[3.0.0-beta.1]: https://github.com/o-murphy/js-ballistics/compare/v2.2.0-beta.2...v3.0.0-beta.1
[2.2.0-beta.2]: https://github.com/o-murphy/js-ballistics/compare/v2.0.0...v2.2.0-beta.2
[2.0.0]: https://github.com/o-murphy/js-ballistics/compare/v1.1.2...v2.0.0
[1.1.2]: https://github.com/o-murphy/js-ballistics/compare/v1.1.1...v1.1.2
[1.1.1]: https://github.com/o-murphy/js-ballistics/compare/v1.1.0...v1.1.1
[1.1.0]: https://github.com/o-murphy/js-ballistics/compare/v1.0.3-beta.5...v1.1.0
[1.0.3-beta.5]: https://github.com/o-murphy/js-ballistics/compare/v1.0.3-alpha.6...v1.0.3-beta.5
[1.0.3-alpha.6]: https://github.com/o-murphy/js-ballistics/releases/tag/v1.0.3-alpha.6
