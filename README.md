# [js-ballistics](https://github.com/o-murphy/js-ballistics)

JavaScript/TypeScript library for small arms ballistic trajectory calculations,
powered by a C++ engine compiled to a standalone WebAssembly module.

![NPM version][npm version badge]
![License][license badge]
[![powered by bclibc]][bclibc repo]
[![Jest][jest badge]][jest workflow]
[![codecov][codecov badge]][codecov]
[![Demo][demo badge]][demo]

[![SWUbanner]][SWUBadge]

## Related projects

**js-ballistics** is part of the [**Ballistics Lab**](https://github.com/ballistics-lab) ecosystem —
one C++/C99 physics core, bindings for every platform (Python, TypeScript, Dart,
MicroPython) and the [**eBalistyka**](https://github.com/ballistics-lab/ebalistyka) app built on
top of it.

---

## Table of Contents

- [js-ballistics](#js-ballistics)
  - [Related projects](#related-projects)
  - [Table of Contents](#table-of-contents)
  - [Development](#development)
    - [Prerequisites](#prerequisites)
    - [Clone](#clone)
    - [WASM toolchain](#wasm-toolchain)
    - [Build](#build)
    - [Run tests](#run-tests)
    - [Lint \& type-check](#lint--type-check)
    - [Deploy to GitHub Pages](#deploy-to-github-pages)
  - [Installation](#installation)
  - [Quick Start](#quick-start)
  - [Core Concepts](#core-concepts)
  - [Usage Examples](#usage-examples)
    - [Basic Trajectory](#basic-trajectory)
    - [Zero-Finding](#zero-finding)
    - [Wind Layers](#wind-layers)
    - [Custom Atmosphere](#custom-atmosphere)
    - [Multi-BC Drag Model](#multi-bc-drag-model)
    - [Coriolis Effect](#coriolis-effect)
    - [Trajectory Flags](#trajectory-flags)
    - [Danger Space](#danger-space)
    - [Powder Temperature Sensitivity](#powder-temperature-sensitivity)
    - [Integration Method](#integration-method)
    - [Custom Calculator Config](#custom-calculator-config)
    - [Dense output and points between the rows](#dense-output-and-points-between-the-rows)
    - [Engine API: apex, maximum range, lofted zero, raw integration](#engine-api-apex-maximum-range-lofted-zero-raw-integration)
    - [Tolerances and config validation](#tolerances-and-config-validation)
  - [Browser / CDN Usage](#browser--cdn-usage)
    - [Via jsDelivr](#via-jsdelivr)
    - [Via unpkg](#via-unpkg)
    - [Interactive HTML Example](#interactive-html-example)
  - [API Reference](#api-reference)
    - [`Calculator`](#calculator)
    - [`HitResult`](#hitresult)
    - [`TrajectoryData` fields](#trajectorydata-fields)
    - [Unit system](#unit-system)
  - [Risk Notice](#risk-notice)

---

## Development

### Prerequisites

- Node.js 22+ (any WebAssembly host works: the module uses no exception handling)
- Yarn (`npm install -g yarn`)
- [uv](https://docs.astral.sh/uv/) and [zig](https://ziglang.org/) (the `ziglang` package) for the bare-WASM build, or
  [wasi-sdk 34+](https://github.com/WebAssembly/wasi-sdk/releases) as an alternative

### Clone

```bash
git clone --recursive https://github.com/o-murphy/js-ballistics.git
cd js-ballistics
yarn install
```

If you already cloned without `--recursive`:

```bash
git submodule update --init --recursive
```

### WASM toolchain

The engine is bclibc's bare WebAssembly module (imports nothing; the core never throws, so it is built without C++
exceptions) and speaks bclibc's flat **C ABI v3** (`BCLIBCFFI_*`: an engine handle and a dense trajectory handle; the 45
exported functions are checked by `scripts/check-wasm.mjs`). `make build-wasm` compiles it with zig (~120 KB):

```bash
uv run --with ziglang make build-wasm     # zig comes from the ziglang package; or put zig on PATH / pass ZIG=/path/to/zig
```

wasi-sdk builds the same module (~1 MB) if you prefer it (wasi-sdk 34.0 is the tested version: it builds, imports nothing and passes
the whole jest suite):

```bash
export WASI_SDK_PATH=/opt/wasi-sdk-34.0
make build WASM_TOOLCHAIN=wasi-sdk
```

**ABI version check.** On load the wrapper reads `BCLIBCFFI_get_version()` and the layout table (97 values) and refuses a module
that is not of C ABI 3 (`AbiMismatchError`). Until bclibc tags `v3.0.0`, the pinned submodule reports a pre-tag build
(`2.2.1-<n>-g<hash>`, or `0.1.0-git-<hash>` from a source tree without tags); the version check accepts those development builds and
relies on the layout table instead. It will refuse a *tagged* 2.x release, and any other major.

To see ABI drift early, the `bclibc main (ABI drift)` workflow builds and tests against the head of bclibc `main` (it commits nothing and is
not a required check).

### Build

```bash
make build          # bare WASM + TypeScript (full build)
make build-wasm     # WASM only  → generates build/bclibc.js (base64-embedded module)
make build-ts       # TypeScript only  → generates dist/
```

### Run tests

```bash
yarn test           # requires WASM to be built first (make build-wasm)
yarn check:wasm     # the built module: no imports, 45 BCLIBCFFI_* exports, every function the wrapper uses
```

Without `build/bclibc.js` a local `yarn test` still runs: it falls back to `__stubs__/`, the engine tests are skipped and only the
pure-TypeScript ones (units, atmosphere, drag tables, ...) run. **In CI (`CI=true`) or with `REQUIRE_WASM=1` a missing build is an error**
(`jest.config.js` refuses to start), so a green CI run never means "the engine tests were skipped"; `ALLOW_WASM_STUB=1` opts out.

### Lint & type-check

```bash
npm run lint        # ESLint
npx tsc --noEmit    # TypeScript type check
```

### Deploy to GitHub Pages

```bash
make build
npm run deploy      # pushes dist/ to the gh-pages branch
```

Then enable GitHub Pages in **Settings → Pages → Branch: `gh-pages`**.

---

## Installation

```bash
npm install js-ballistics
# or
yarn add js-ballistics
```

The WASM engine is bundled inside the package — no separate build step required.

---

## Quick Start

```typescript
import {
    Calculator,
    Shot,
    Weapon,
    Ammo,
    DragModel,
    DragTables,
    Atmo,
    Wind,
    UNew,
    Distance,
    Velocity,
    Angular,
} from "js-ballistics";

const dm = new DragModel({
    bc: 0.223,
    dragTable: DragTables.G7,
    weight: 168,
    diameter: 0.308,
});
const ammo = new Ammo({ dm, mv: UNew.FPS(2750) });
const weapon = new Weapon({ sightHeight: UNew.Inch(2) });
const shot = new Shot({ weapon, ammo });

const calc = new Calculator();
await calc.setWeaponZero(shot, UNew.Yard(100));

const result = await calc.fire({
    shot,
    trajectoryRange: UNew.Yard(1000),
    trajectoryStep: UNew.Yard(100),
});

result.samples.forEach((p) => {
    console.log(
        `${p.distance.In(Distance.Yard).toFixed(0)} yd` +
            `  drop: ${p.height.In(Distance.Inch).toFixed(1)} in` +
            `  vel: ${p.velocity.In(Velocity.FPS).toFixed(0)} fps`
    );
});
```

---

## Core Concepts

| Class            | Purpose                                                                         |
| ---------------- | ------------------------------------------------------------------------------- |
| `DragModel`      | Ballistic coefficient + drag table (G1, G7, …)                                  |
| `Ammo`           | Bullet + muzzle velocity + powder temperature                                   |
| `Weapon`         | Sight height, twist rate, zero elevation                                        |
| `Atmo`           | Atmospheric conditions (altitude, temp, pressure, humidity); `temperatureAtAltitude`, `pressureAtAltitude`, `getDensityAndMachForAltitude`, `machC` / `machK` |
| `Wind`           | Wind layer (velocity, direction, until-distance)                                |
| `Shot`           | Combines all inputs; holds look/relative/cant angles and Coriolis               |
| `Calculator`     | Engine wrapper; async `fire()`, `setWeaponZero()`, `barrelElevationForTarget()` |
| `HitResult`      | Trajectory array + error + flag helpers                                         |
| `TrajectoryData` | Per-point data: distance, height, velocity, windage, energy, OGW, …             |

---

## Usage Examples

### Basic Trajectory

```typescript
import {
    Calculator,
    Shot,
    Weapon,
    Ammo,
    DragModel,
    DragTables,
    UNew,
} from "js-ballistics";

const shot = new Shot({
    weapon: new Weapon({ sightHeight: UNew.Inch(1.5) }),
    ammo: new Ammo({
        dm: new DragModel({ bc: 0.295, dragTable: DragTables.G7 }),
        mv: UNew.MPS(900),
    }),
});

const calc = new Calculator();
await calc.setWeaponZero(shot, UNew.Meter(100));

const hit = await calc.fire({
    shot,
    trajectoryRange: UNew.Meter(1000),
    trajectoryStep: UNew.Meter(100),
});

hit.samples.forEach((p) => console.log(p.formatted().join("  ")));
```

---

### Zero-Finding

```typescript
// setWeaponZero modifies shot.weapon.zeroElevation in place
await calc.setWeaponZero(shot, UNew.Meter(200));

// or get the elevation angle without modifying the shot
const elevation = await calc.barrelElevationForTarget(shot, UNew.Meter(200));
console.log(`Elevation: ${elevation.In(Angular.MOA).toFixed(2)} MOA`);
```

---

### Wind Layers

```typescript
import { Wind, UNew } from "js-ballistics";

// 5 m/s from the right up to 300 m, then 3 m/s head-on beyond
const winds = [
    new Wind({
        velocity: UNew.MPS(5),
        directionFrom: UNew.Degree(90),
        untilDistance: UNew.Meter(300),
    }),
    new Wind({ velocity: UNew.MPS(3), directionFrom: UNew.Degree(0) }),
];

const shot = new Shot({ weapon, ammo, winds });
```

---

### Custom Atmosphere

```typescript
import { Atmo, Vacuum, UNew } from "js-ballistics";

// ICAO standard at sea level
const standard = Atmo.standard();

// Custom conditions
const hot_dry = new Atmo({
    altitude: UNew.Meter(500),
    temperature: UNew.Celsius(35),
    pressure: UNew.hPa(1000),
    humidity: 0.2,
});

// Vacuum (no drag — useful for testing)
const vac = new Vacuum({ altitude: UNew.Foot(0) });

const shot = new Shot({ weapon, ammo, atmo: hot_dry });
```

---

### Multi-BC Drag Model

Use measured BCs at several velocity/Mach nodes for better accuracy:

```typescript
import { DragModelMultiBC, BCPoint, DragTables, UNew } from "js-ballistics";

const dm = DragModelMultiBC({
    bcPoints: [
        new BCPoint({ BC: 0.275, V: UNew.MPS(900) }),
        new BCPoint({ BC: 0.26, V: UNew.MPS(700) }),
        new BCPoint({ BC: 0.245, V: UNew.MPS(500) }),
    ],
    dragTable: DragTables.G7,
    weight: 175,
    diameter: 0.308,
});
```

---

### Coriolis Effect

```typescript
const shot = new Shot({
    weapon,
    ammo,
    coriolis: {
        latitudeDeg: 48.5, // Kyiv latitude
        azimuthDeg: 90.0, // shooting East
    },
});

// Or set after construction:
shot.latitudeDeg = 48.5;
shot.azimuthDeg = 90.0;
```

Omit `azimuthDeg` for the flat-fire approximation (horizontal drift only). Omit
`latitudeDeg` entirely to disable Coriolis.

---

### Trajectory Flags

Request specific event points and look them up by flag:

```typescript
import { TrajFlag } from "js-ballistics";

const hit = await calc.fire({
    shot,
    trajectoryRange: UNew.Yard(1000),
    trajectoryStep: UNew.Yard(10),
    filterFlags: TrajFlag.ALL,
});

const zeroDown = hit.flag(TrajFlag.ZERO_DOWN);
const apex = hit.flag(TrajFlag.APEX);
const mach1 = hit.flag(TrajFlag.MACH);

console.log(
    `Zero crossing: ${zeroDown?.distance.In(Distance.Yard).toFixed(1)} yd`
);
console.log(`Apex at:       ${apex?.distance.In(Distance.Yard).toFixed(1)} yd`);
console.log(
    `Mach 1 at:     ${mach1?.distance.In(Distance.Yard).toFixed(1)} yd`
);
```

Available flags: `NONE`, `ZERO_UP`, `ZERO_DOWN`, `ZERO`, `MACH`, `RANGE`,
`APEX`, `ALL`, `MRT`.

---

### Danger Space

```typescript
// How much ranging error is tolerable for a 1.5 m tall target at 500 m?
const ds = await hit.dangerSpace(UNew.Meter(500), UNew.Meter(1.5));

console.log(
    `Danger space begin: ${ds.begin.distance.In(Distance.Meter).toFixed(1)} m`
);
console.log(
    `Danger space end:   ${ds.end.distance.In(Distance.Meter).toFixed(1)} m`
);
console.log(
    `Depth:              ${(
        ds.end.slantDistance.In(Distance.Meter) -
        ds.begin.slantDistance.In(Distance.Meter)
    ).toFixed(1)} m`
);
```

---

### Powder Temperature Sensitivity

```typescript
const ammo = new Ammo({ dm, mv: UNew.FPS(2750), powderTemp: UNew.Celsius(15) });

// Compute sensitivity from two measurements
ammo.calcPowderSens(UNew.FPS(2723), UNew.Celsius(0));
ammo.usePowderSensitivity = true;

// Velocity is now automatically adjusted for the atmosphere's powder temperature
const shot = new Shot({
    weapon,
    ammo,
    atmo: new Atmo({ temperature: UNew.Celsius(-10) }),
});
```

---

### Integration Method

Choose between RK4 (more accurate, default), Euler (faster), and Velocity Verlet (energy-conserving):

```typescript
import { Calculator, IntegrationMethod } from "js-ballistics";

const calcRK4 = new Calculator({ method: IntegrationMethod.RK4 });
const calcEuler = new Calculator({ method: IntegrationMethod.EULER });
const calcVerlet = new Calculator({ method: IntegrationMethod.VELOCITY_VERLET });
```

---

### Custom Calculator Config

```typescript
const calc = new Calculator({
    method: IntegrationMethod.RK4,
    config: {
        minimumVelocity: 100, // fps — stop when velocity drops below this
        minimumAltitude: -1000, // ft  — stop when altitude drops below this
        maximumDrop: -5000, // ft  — stop when drop exceeds this
        stepMultiplier: 0.5, // halve integration step for higher precision
    },
});
```

---

### Dense output and points between the rows

`fire` returns the rows you asked for (every `trajectoryStep`, and the events). With `denseOutput: true` the result also keeps the
accepted steps of the integrator (`HitResult.denseSteps`), and `HitResult.getAt` interpolates in them (bclibc's interpolation) for
the keys time, distance and slant height, giving a full record at any point:

```typescript
const calc = new Calculator({ method: IntegrationMethod.DOPRI });
const hit = await calc.fire({
    shot,
    trajectoryRange: UNew.Meter(1000),
    trajectoryStep: UNew.Meter(100),
    denseOutput: true, // the adaptive methods also take relativeTolerance / absoluteTolerance (default 1e-6)
});

const at150 = await hit.getAt(1, UNew.Meter(150).foot); // key DISTANCE (1), the value in feet
const at1s = await hit.getAt(0, 1.0); // key TIME (0), seconds
```

Without `denseOutput`, `getAt` interpolates between the rows (three-point PCHIP). `HitResult.getAtDistance` is the nearest row, not an
interpolation. A value the trajectory does not reach is an `OutOfBoundsError`.

Errors that are not a solver's have types of their own (`BclibcError`, with `kind`): `DomainError` (`lhs`, `rhs`),
`InvalidArgumentError` and `OutOfBoundsError` (`requestedValue`, `minimumValue`, `maximumValue`).

---

### Engine API: apex, maximum range, lofted zero, raw integration

`Calculator` has the operations of py_ballisticcalc's `EngineProtocol` (and of its engines), in camelCase. All are `async` and take a
`Shot`; distances are a `Distance` or a number in the preferred units.

| py_ballisticcalc                             | js-ballistics                                             | Returns                                             |
| -------------------------------------------- | --------------------------------------------------------- | --------------------------------------------------- |
| `find_apex(shot)`                            | `findApex(shot)`                                          | `TrajectoryData` (flag `APEX`)                      |
| `find_max_range(shot, angle_bracket_deg)`    | `findMaxRange(shot, [0, 90])`                             | `[Distance, Angular]` (slant range, launch angle)   |
| `zero_angle(shot, distance)`                 | `zeroAngle(shot, distance)`                               | `Angular`: total elevation, look angle included     |
| `zero_point(shot, distance)`                 | `zeroPoint(shot, distance)`                               | `[Angular, TrajectoryData]` (terminal `RANGE` point) |
| `find_zero_angle(shot, distance, lofted)`    | `findZeroAngle(shot, distance, lofted = false)`           | `Angular`                                           |
| `find_zero_point(shot, distance, lofted)`    | `findZeroPoint(shot, distance, lofted = false)`           | `[Angular, TrajectoryData]`                         |
| `integrate_raw_at(shot, key, value)`         | `integrateRawAt(shot, key, value)`                        | `[BaseTrajData, TrajectoryData]`                    |
| `get_calc_step()`                            | `getCalcStep()`                                           | seconds                                             |
| `get_step_stats()`, `integration_step_count` | `getStepStats()`, `integrationStepCount`                  | `[accepted, rejected]` of the last `fire`           |
| `relative_tolerance`, `absolute_tolerance`   | `relativeTolerance`, `absoluteTolerance` (get and set)    | number                                              |
| `APEX_IS_MAX_RANGE_RADIANS`, `ALLOWED_ZERO_ERROR_FEET` | `Calculator.APEX_IS_MAX_RANGE_RADIANS`, `Calculator.ALLOWED_ZERO_ERROR_FEET` | number              |

The two zero searches are the ones of Python: `zeroAngle` / `zeroPoint` are Newton's method with Ridder's as the fallback (what
`barrelElevationForTarget`, `setWeaponZero` and `aim` use, relative to the look angle and the weapon zero); `findZeroAngle` /
`findZeroPoint` are Ridder's method only, and with `lofted: true` give the higher arc (between the elevation of maximum range and 89.9
degrees) that reaches the same point. They return the total elevation (look angle included), as the Python engines do.
`integrateRawAt` takes the key by the attribute names of Python's `BaseTrajData` (`"time"`, `"mach"`, `"position.x"`, `"position.y"`,
`"position.z"`, `"velocity.x"`, `"velocity.y"`, `"velocity.z"`) or by a `BaseTrajDataInterpKey`; the value is in feet, seconds, feet per
second.

```typescript
const calc = new Calculator();
const apex = await calc.findApex(shot); // the shot needs a barrel elevation above 0
const [maxRange, angle] = await calc.findMaxRange(shot); // or findMaxRange(shot, [0, 45])
const low = await calc.findZeroAngle(shot, UNew.Meter(100));
const high = await calc.findZeroAngle(shot, UNew.Meter(100), true); // lofted
const [raw, full] = await calc.integrateRawAt(shot, "position.x", UNew.Meter(300).foot);
```

Not exposed: Python's private `_find_zero_newton` (Newton's method without the fallback), `error_at_distance` and `range_for_angle`
(nested functions of the Python zero and max-range searches, not part of the protocol). bclibc has them (`BCLIBCFFI_engine_zero_angle`,
`_error_at_distance`, `_range_for_angle`), and they can be added without a change to the existing API.

---

### Tolerances and config validation

The adaptive methods (`CASH_KARP`, `DOPRI`, `TSITOURAS`) take `config.relativeTolerance` (finite and positive) and
`config.absoluteTolerance` (finite and non-negative), both 1e-6 by default; they apply to every operation, and `fire` can override them for
one call. The fixed-step methods ignore them. They are checked with the messages of py_ballisticcalc, as an `InvalidArgumentError` (a
`ValueError` there): when the `Calculator` of an adaptive method is made, in the `relativeTolerance` / `absoluteTolerance` setters (any method), and at every operation:

| value                                    | error                                                              |
| ---------------------------------------- | ------------------------------------------------------------------ |
| `relativeTolerance` NaN, infinite, <= 0  | `InvalidArgumentError`: `relative_tolerance must be finite and positive`   |
| `absoluteTolerance` NaN, infinite, < 0   | `InvalidArgumentError`: `absolute_tolerance must be finite and non-negative` |
| `gravityConstant` zero, positive, NaN, infinite | `InvalidArgumentError`: `gravity_constant must be negative and finite, in ft/s^2 with the y axis up, ...` (bclibc's text) |
| `stepMultiplier` 0 or negative           | `InvalidArgumentError`: `DEFAULT_TIME_STEP (times cStepMultiplier) must be positive, got <step>` |
| `stepMultiplier` NaN                     | `SolverRuntimeError`: `Non-finite integration state (NaN or Inf in position or velocity): ...` |

```typescript
const calc = new Calculator({ method: IntegrationMethod.DOPRI, config: { relativeTolerance: 1e-8 } });
calc.absoluteTolerance = 1e-9;
await calc.fire({ shot, trajectoryRange: 1000 });
const [accepted, rejected] = calc.getStepStats(); // of that fire; a fixed-step method has [steps, 0]
```

---

## Browser / CDN Usage

### Via jsDelivr

```html
<script type="module">
    import {
        Calculator,
        Shot,
        Weapon,
        Ammo,
        DragModel,
        DragTables,
        UNew,
    } from "https://cdn.jsdelivr.net/npm/js-ballistics/dist/index.js";

    const calc = new Calculator();
    // ... use as in Node.js examples above
</script>
```

### Via unpkg

```html
<script type="module">
    import * as Ballistics from "https://unpkg.com/js-ballistics/dist/index.js";
    const { Calculator, UNew, DragTables } = Ballistics;
</script>
```

### Interactive HTML Example

**[Live demo →](https://o-murphy.github.io/js-ballistics/)**

A full browser demo with trajectory chart is included in the package at
[`dist/index.html`](src/index.html). Open it directly or serve with any static
file server after running `yarn build`.

```bash
yarn build
npx serve dist/
```

---

## API Reference

### `Calculator`

```typescript
new Calculator(options?: { method?: IntegrationMethod; config?: Partial<Config> })

calc.fire({
    shot:             Shot,
    trajectoryRange:  number | Distance,
    trajectoryStep?:  number | Distance,   // default: same as range (one output point)
    timeStep?:        number,              // integration sub-step in seconds
    filterFlags?:     TrajFlag,            // default: TrajFlag.RANGE
    raiseRangeError?: boolean,             // default: true
}): Promise<HitResult>

calc.setWeaponZero(shot: Shot, distance: number | Distance): Promise<Angular>
calc.barrelElevationForTarget(shot: Shot, distance: number | Distance): Promise<Angular>

// the engine API (see "Engine API" above)
calc.findApex(shot: Shot): Promise<TrajectoryData>
calc.findMaxRange(shot: Shot, angleBracketDeg?: [number, number]): Promise<[Distance, Angular]>
calc.zeroAngle(shot: Shot, distance: number | Distance): Promise<Angular>
calc.zeroPoint(shot: Shot, distance: number | Distance): Promise<[Angular, TrajectoryData]>
calc.findZeroAngle(shot: Shot, distance: number | Distance, lofted?: boolean): Promise<Angular>
calc.findZeroPoint(shot: Shot, distance: number | Distance, lofted?: boolean): Promise<[Angular, TrajectoryData]>
calc.integrateRawAt(shot: Shot, key: string | BaseTrajDataInterpKey, value: number): Promise<[BaseTrajData, TrajectoryData]>
calc.getCalcStep(): number
calc.getStepStats(): [number, number]
calc.integrationStepCount: number
calc.relativeTolerance: number   // get / set
calc.absoluteTolerance: number   // get / set
```

### `HitResult`

```typescript
hit.records: TrajectoryData[]     // exact, chronological output: every scheduled sample and every event, each its own row
hit.samples: TrajectoryData[]     // deterministic RANGE/TIME schedule table; a sample is annotated with an event's flag
                                   // only when the two are the same instant, never merely the nearest one
hit.events:  TrajectoryData[]     // exact ZERO/MACH/APEX/MRT event rows
hit.error?:  Error                // set when raiseRangeError=false and shot is incomplete
hit.flag(flag: TrajFlag): TrajectoryData | undefined
hit.zeros():    TrajectoryData[]
hit.getAtDistance(d: Distance): TrajectoryData
hit.getAt(key, value, epsilon?, startFromTime?): Promise<TrajectoryData>
hit.dangerSpace(atRange, targetHeight): Promise<DangerSpace>
```

### `TrajectoryData` fields

`time`, `distance`, `velocity`, `mach`, `height`, `slantHeight`, `dropAngle`,
`windage`, `windageAngle`, `slantDistance`, `angle`, `densityRatio`, `drag`,
`energy`, `ogw`, `flag`

### Unit system

The conversion factors are the exact SI / legal definitions, as in py_ballisticcalc: 1 ft = 0.3048 m, 1 lb = 0.45359237 kg (= 7000 gr),
g0 = 9.80665 m/s², 1 nmi = 1852 m, 1 mile = 1609.344 m, 1 atm = 101325 Pa = 760 mmHg (so 1 atm = 1013.25 hPa exactly), 1 inch/100 yd and
1 cm/100 m are the linear slopes 1/3600 and 1/10000 (not `atan`). An `Angular` is normalised to (-π, π] (540° is 180°, -270° is 90°).

```typescript
// Construct a unit value
UNew.Meter(100)      UNew.Foot(328)    UNew.Yard(109)
UNew.MPS(900)        UNew.FPS(2953)    UNew.MPH(35)
UNew.Celsius(15)     UNew.Fahrenheit(59)
UNew.hPa(1013.25)    UNew.InHg(29.92)
UNew.Degree(5)       UNew.MOA(17.2)    UNew.Radian(0.0873)
UNew.Grain(168)      UNew.Gram(10.9)
UNew.Inch(0.308)

// Convert
value.In(Distance.Meter)   // → number
value.foot                 // shorthand for .In(Distance.Foot)
value.meter                // shorthand for .In(Distance.Meter)
```

---

## Risk Notice

The library performs a limited simulation of a complex physical process and uses
many approximations. Calculation results **must not** be considered as
completely or reliably reflecting actual projectile behavior.

Results may be used for educational purposes only. They **must not** be
considered reliable for applications where incorrect results could cause
financial harm or endanger human life.

THE CODE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND.


<!-- REUSABLE LINKS -->

[npm version badge]: https://img.shields.io/npm/v/js-ballistics?style=flat-square&logo=npm
[license badge]: https://img.shields.io/npm/l/js-ballistics?style=flat-square
[jest badge]:
    https://github.com/o-murphy/js-ballistics/actions/workflows/test.yml/badge.svg
[jest workflow]: https://github.com/o-murphy/js-ballistics/actions/workflows/test.yml
[codecov badge]: https://codecov.io/gh/o-murphy/js-ballistics/graph/badge.svg
[codecov]: https://codecov.io/gh/o-murphy/js-ballistics
[demo badge]: https://img.shields.io/badge/demo-live-blue
[demo]: https://o-murphy.github.io/js-ballistics/
[SWUbanner]:
    https://img.shields.io/badge/made_in-Ukraine-ffd700.svg?labelColor=0057b7&style=flat-square
[SWUBadge]: https://stand-with-ukraine.pp.ua

<!-- EXTRA -->

[bclibc repo]: https://github.com/ballistics-lab/bclibc
[powered by bclibc]:
https://img.shields.io/badge/bclibc-0d1228?logo=data%3Aimage%2Fsvg%2Bxml%3Bbase64%2CPD94bWwgdmVyc2lvbj0iMS4wIiBzdGFuZGFsb25lPSJubyI%2FPgo8IURPQ1RZUEUgc3ZnIFBVQkxJQyAiLS8vVzNDLy9EVEQgU1ZHIDIwMDEwOTA0Ly9FTiIgImh0dHA6Ly93d3cudzMub3JnL1RSLzIwMDEvUkVDLVNWRy0yMDAxMDkwNC9EVEQvc3ZnMTAuZHRkIj4KPHN2ZyB2ZXJzaW9uPSIxLjAiIHhtbG5zPSJodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2ZyIgd2lkdGg9IjEwMjQuMDAwMDAwcHQiIGhlaWdodD0iMTAyNC4wMDAwMDBwdCIgdmlld0JveD0iMCAwIDEwMjQuMDAwMDAwIDEwMjQuMDAwMDAwIiBwcmVzZXJ2ZUFzcGVjdFJhdGlvPSJ4TWlkWU1pZCBtZWV0Ij4KCTxjaXJjbGUgY3g9IjUxMiIgY3k9IjUxMiIgcj0iNTEyIiBmaWxsPSIjMGQxMjI4IiAvPgoJPGcgdHJhbnNmb3JtPSJ0cmFuc2xhdGUoLTEwMCwxMTI0KSBzY2FsZSgwLjEyMDAwMCwtMC4xMjAwMDApIiBmaWxsPSIjRkZGRkZGIiBzdHJva2U9Im5vbmUiPgoJCTxwYXRoIGQ9Ik01MDU1IDgwNzEgYy0xNjcgLTMzMyAtMjczIC03NjggLTI5MiAtMTE5OCBsLTYgLTE0MyAzNDYgMCAzNDcgMCAwCjYzIGMwIDI3NSAtODAgNzMxIC0xNzUgMTAwNyAtMzkgMTEyIC0xNDUgMzQzIC0xNjMgMzU0IC03IDQgLTI5IC0yOCAtNTcgLTgzegptLTE1IC0yODkgYy00NiAtMjI1IC05MCAtNjYzIC05MCAtODk0IDAgLTEwNCAtMiAtMTA4IC02MSAtMTA4IGwtNDkgMCAwIDc4CmMxIDE1OSA0OCA0ODIgMTAxIDY5MCAzNCAxMzQgMTE5IDM5NiAxMjUgMzg5IDMgLTMgLTkgLTcyIC0yNiAtMTU1eiIgLz4KCQk8cGF0aCBkPSJNNDcxMCA2NDA2IGwwIC0yNDQgMjMgLTYgYzEyIC0zIDMyIC02IDQ1IC02IGwyMiAwIDAgMjI1IDAgMjI1IDY1IDAKNjUgMCAwIC0yMjUgMCAtMjI1IDI4MyAyIDI4MiAzIDMgMjQ4IDIgMjQ3IC0zOTUgMCAtMzk1IDAgMCAtMjQ0eiIgLz4KCQk8cGF0aCBkPSJNNDQyNCA2MTExIGMtMTggLTUgLTQ4IC0xOCAtNjggLTMwIC0xMzcgLTg1IC0xMjAgLTMwMCAyOSAtMzcwIGw0NgotMjEgLTMgLTUzMyAtMyAtNTMyIC0yMyAtNTggYy0xOCAtNDUgLTU0NSAtODUwIC04NzkgLTEzNDMgLTc2IC0xMTMgLTExMgotMjkxIC04MyAtNDE1IDQxIC0xNzcgMTY5IC0zMTIgMzQwIC0zNTkgNTkgLTE3IDI1OTMgLTE1IDI2NTUgMiAxMTQgMzAgMjMzCjEyMiAyODcgMjI0IDc2IDE0MiA3NyAzNDMgMyA0ODYgLTI4IDU0IC0xMzMgMjEzIC01NzMgODc1IC0xNzYgMjY2IC0zMzEgNTA5Ci0zNDQgNTQwIC0yMyA1OCAtMjMgNjAgLTI2IDU4OCBsLTMgNTMwIDQ1IDE4IGM1MiAyMiAxMDEgODAgMTE3IDE0MSAyNCA5MAotMjMgMTk2IC0xMDYgMjM2IC01NCAyNiAtMTk5IDM1IC0yMDEgMTMgLTEgLTcgLTIgLTE3IC0zIC0yMiAwIC01IC04OCAtNwotMjA4IC0zIC0xNTQgNCAtMjA0IDIgLTE5OSAtNiA0IC03IDE1IC0xMiAyNiAtMTIgMTAgMCA5MiAtMTMgMTgxIC0yOSA5MCAtMTYKMjA2IC0zMyAyNTggLTM3IDEwOSAtNyAxNDEgLTI3IDE0MSAtODYgLTEgLTYwIC00OCAtOTggLTEyNSAtOTggbC00NiAwIDMKLTU5MiAzIC01OTMgMjUgLTcwIGMxOCAtNTIgODAgLTE1NCAyNDEgLTM5NSA0NzYgLTcxNCA2ODkgLTEwNDMgNzEwIC0xMDk3IDE2Ci00NCAyMiAtNzkgMjIgLTE0MyAwIC0xNzQgLTgxIC0yOTMgLTIzNyAtMzQ3IC00OCAtMTcgLTEyNSAtMTggLTEzMzEgLTE4CmwtMTI4MCAwIC02NSAzMSBjLTc5IDM4IC0xMzEgODkgLTE2OCAxNjMgLTI1IDUxIC0yNyA2NiAtMjcgMTcxIDAgOTggMyAxMjIKMjIgMTYzIDEzIDI3IDExNiAxODkgMjI5IDM2MCAxMTQgMTcyIDMwOCA0NjQgNDMyIDY1MCAxMjMgMTg1IDIzNiAzNjMgMjUyCjM5NSA1NCAxMTEgNTUgMTIwIDU1IDc0MiBsMCA1NzUgLTUwIDYgYy0yNyAzIC01OCA5IC02OCAxNCAtMjcgMTEgLTQ5IDYyIC00Mgo5NCAxMCA0OCA0MyA2OSAxMTAgNzMgbDYwIDMgMCA2MCAwIDYwIC01MCAyIGMtMjcgMSAtNjQgLTIgLTgxIC02eiIgLz4KCQk8cGF0aCBkPSJNNDcwMCA1MzY5IGMwIC00MjggLTQgLTcwNyAtMTEgLTc1MiAtMjMgLTE1NyAtNTggLTIzMCAtMjYzIC01NDAKLTg0IC0xMjggLTE5NSAtMjk3IC0yNDggLTM3NyAtNTIgLTgwIC0xNjYgLTI1MyAtMjUzIC0zODUgLTg3IC0xMzIgLTE2OSAtMjYwCi0xODIgLTI4NCAtNDMgLTgyIC0yNiAtMTk3IDM5IC0yNTggNTkgLTU2IC03IC01MyAxMzI3IC01MyBsMTIyOSAwIDUyIDI4IGM5OAo1MSAxMzIgMTc2IDc3IDI4MiAtMjMgNDUgLTI2MSA0MTAgLTYzMyA5NzUgLTIzOCAzNjEgLTI1OCAzOTUgLTMwMiA1NDQgLTE0CjQ5IC0xNyAxMzkgLTIyIDcxNiBsLTUgNjYwIC0xMTUgMTcgYy02MyAxMCAtMTg1IDI5IC0yNzEgNDMgLTIxNyAzNSAtMTk5IDM5Ci0xOTkgLTQ4IDAgLTQxIC00IC0xNTQgLTEwIC0yNTMgLTUgLTk4IC0xNyAtMzEyIC0yNSAtNDc0IC05IC0xNjIgLTIwIC0zNDcKLTI1IC00MTAgLTUgLTYzIC0xMCAtMTQ1IC0xMCAtMTgyIDAgLTM4IC00IC02OCAtOCAtNjggLTggMCAtMjggNTcwIC0zOSAxMTU3CmwtNiAzMzEgLTMwIDYgYy0xNiAzIC0zOCA2IC00OCA2IC0xOCAwIC0xOSAtMjIgLTE5IC02ODF6IG0xMDMyIC0xNDI2IGM5IC0xMAo3NCAtMTA2IDE0NCAtMjE1IDcxIC0xMDggMjAzIC0zMDkgMjk0IC00NDcgMjEwIC0zMTggMjAyIC0zMDUgMjA0IC0zNTMgMSAtMzIKLTUgLTQ1IC0yNyAtNjQgbC0yOCAtMjQgLTEyMTUgMCAtMTIxNSAwIC0yNCAyNSBjLTE5IDE4IC0yNSAzNSAtMjUgNjggMCA0MQoxNyA2OSAyMDYgMzU4IDExNCAxNzMgMjU5IDM5NCAzMjMgNDkxIGwxMTYgMTc4IDYxNiAwIGM1NzQgMCA2MTcgLTEgNjMxIC0xN3oiIC8%2BCgk8L2c%2BCjwvc3ZnPgo%3D&label=powered%20by
