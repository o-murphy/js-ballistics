import { Shot } from "./shot";
import { UNew, Angular, Distance, unitTypeCoerce, preferredUnits, Unit } from "./unit";
import {
    WasmManager,
    ShotPropsInput,
    Config,
    IntegrationMethod,
    TrajectoryRequest,
    ZeroPointResult,
    _TrajFlag,
    HitOutput,
    TrajFlag,
    BaseTrajData,
    BaseTrajDataInterpKey,
} from "./_wasm";
import {
    ALLOWED_ZERO_ERROR_FEET,
    APEX_IS_MAX_RANGE_RADIANS,
    DEFAULT_TIME_STEP,
    checkAbsoluteTolerance,
    checkRelativeTolerance,
} from "./wasm/engine";
import { HitResult, TrajectoryData } from "./trajectory_data";
import { cGravityImperial } from "./constants";
import { InvalidArgumentError, SolverRuntimeError } from "./exceptions";

export { Calculator, APEX_IS_MAX_RANGE_RADIANS, ALLOWED_ZERO_ERROR_FEET };

/** Default tolerance of the adaptive methods (relative and absolute) */
export const cDefaultTolerance = 1e-6;

const ADAPTIVE = [IntegrationMethod.CASH_KARP, IntegrationMethod.DOPRI, IntegrationMethod.TSITOURAS] as const;
const isAdaptive = (method: IntegrationMethod): boolean => (ADAPTIVE as readonly number[]).includes(method);

/**
 * The keys `Calculator.integrateRawAt` integrates to, by the attribute names of py_ballisticcalc's `BaseTrajData`
 * (its `key_attribute`).
 */
export const BASE_TRAJ_KEYS: Readonly<Record<string, BaseTrajDataInterpKey>> = {
    time: BaseTrajDataInterpKey.TIME,
    mach: BaseTrajDataInterpKey.MACH,
    "position.x": BaseTrajDataInterpKey.POS_X,
    "position.y": BaseTrajDataInterpKey.POS_Y,
    "position.z": BaseTrajDataInterpKey.POS_Z,
    "velocity.x": BaseTrajDataInterpKey.VEL_X,
    "velocity.y": BaseTrajDataInterpKey.VEL_Y,
    "velocity.z": BaseTrajDataInterpKey.VEL_Z,
};

/** Maximum allowed slant-error in feet to end zero search */
export const cZeroFindingAccuracy = 0.000005;

/** Maximum number of iterations for zero search */
export const cMaxIterations = 40;

/** Minimum altitude in feet (below sea level) */
export const cMinimumAltitude = -1500;

/** Maximum drop from muzzle in feet to continue trajectory */
export const cMaximumDrop = -10000;

/** Minimum velocity in fps to continue trajectory */
export const cMinimumVelocity = 50.0;

/** Gravity constant in feet per second squared */
export const cGravityConstant = -cGravityImperial;

/** Multiplier for engine's default step (changes integration speed & precision) */
export const cStepMultiplier = 1.0;

/** Default configuration for shot calculations */
export const DEFAULT_CONFIG: Config = {
    zeroFindingAccuracy: cZeroFindingAccuracy,
    maxIterations: cMaxIterations,
    minimumAltitude: cMinimumAltitude,
    maximumDrop: cMaximumDrop,
    minimumVelocity: cMinimumVelocity,
    gravityConstant: cGravityConstant,
    stepMultiplier: cStepMultiplier,
};

/**
 * A class for performing ballistic trajectory calculations.
 *
 * All methods automatically initialize the WASM module on first call,
 * so no manual initialization is required.
 *
 * @example
 * ```typescript
 * // Simple usage - no initialization needed
 * const calc = new Calculator();
 * const elevation = await calc.barrelElevationForTarget(shot, 1000);
 *
 * // With custom configuration
 * const calc = new Calculator({
 *     method: { value: 1 },
 *     config: { maximumDrop: 1000 }
 * });
 * ```
 */
class Calculator {
    public method: IntegrationMethod;
    public config: Config;

    /** Radians from vertical where the apex is the maximum range (`APEX_IS_MAX_RANGE_RADIANS` of the Python base engine) */
    static readonly APEX_IS_MAX_RANGE_RADIANS = APEX_IS_MAX_RANGE_RADIANS;

    /** Allowed range error (along the sight line), in feet, of a zero angle (`ALLOWED_ZERO_ERROR_FEET` of the Python base engine) */
    static readonly ALLOWED_ZERO_ERROR_FEET = ALLOWED_ZERO_ERROR_FEET;

    private _stepStats: [number, number] = [0, 0];

    /**
     * Creates an instance of Calculator.
     *
     * @param options Configuration options
     * @param options.method The integration method to use
     * @param options.config The calculation configuration
     */
    constructor(options?: Partial<Pick<ShotPropsInput, "config" | "method">>) {
        options = options ?? {};
        this.method = options.method ?? IntegrationMethod.RK4;
        this.config = { ...DEFAULT_CONFIG, ...(options.config ?? {}) };

        // The adaptive engines of Python check their tolerances when they are made (ValueError)
        if (isAdaptive(this.method)) {
            if (this.config.relativeTolerance !== undefined) checkRelativeTolerance(this.config.relativeTolerance);
            if (this.config.absoluteTolerance !== undefined) checkAbsoluteTolerance(this.config.absoluteTolerance);
        }

        // Ensure maximumDrop and minimumAltitude are negative (like Python does)
        // C++ engine expects: height < maximumDrop (triggers when bullet drops too far)
        // C++ engine expects: altitude < minimumAltitude (triggers when too low)
        // this.config.maximumDrop = -Math.abs(this.config.maximumDrop);
        // this.config.minimumAltitude = -Math.abs(this.config.minimumAltitude);
    }

    /**
     * Calculates the barrel elevation required to hit a target at a specified distance.
     *
     * This method automatically initializes the WASM module on first call.
     *
     * @param shot The shot parameters including weapon and ammo data
     * @param targetDistance The distance to the target (number in default units or Distance object)
     * @returns The required barrel elevation
     *
     * @example
     * ```typescript
     * const calc = new Calculator();
     * const elevation = await calc.barrelElevationForTarget(shot, 1000);
     * console.log(`Elevation: ${elevation.In(Angular.Radian)} rad`);
     * ```
     */
    async barrelElevationForTarget(
        shot: Shot,
        targetDistance: number | Distance
    ): Promise<Angular> {
        const _targetDistance = unitTypeCoerce(targetDistance, Distance, preferredUnits.distance);

        // Auto-initialize WASM if needed
        const engine = await WasmManager.init();

        const totalElevationRad = engine.findZeroAngle(
            shot.toWasmShotProps(this.method, this.config),
            _targetDistance.foot
        );

        return UNew.Radian(totalElevationRad - shot.lookAngle.rad);
    }

    /**
     * Calculate a target's zero solution and retain its trajectory point.
     *
     * This method automatically initializes the WASM module on first call.
     *
     * @param shot The shot parameters including weapon and ammo data
     * @param targetDistance The distance to the target (number in default units or Distance object)
     * @returns The vertical hold relative to the weapon's zero, the windage
     *      angle, and the trajectory point evaluated by the successful
     *      zero-finding iteration.
     *
     * @example
     * ```typescript
     * const calc = new Calculator();
     * const [verticalHold, windage, data] =
     *     await calc.aimingSolutionForTarget(shot, 1000);
     * ```
     */
    async aim(
        shot: Shot,
        targetDistance: number | Distance
    ): Promise<[Angular, Angular, TrajectoryData]> {
        const _targetDistance = unitTypeCoerce(targetDistance, Distance, preferredUnits.distance);

        // Auto-initialize WASM if needed
        const engine = await WasmManager.init();

        shot.checkCant(); // fail before solving
        const { angle_rad: totalElevationRad, point, has_point } = engine.findZeroPoint(
            shot.toWasmShotProps(this.method, this.config),
            _targetDistance.foot
        );

        if (!has_point) {
            throw new SolverRuntimeError("Zero-angle fast path did not evaluate a trajectory point");
        }

        // The shot fires the pitch `zeroElevation + relativeAngle` in the canted sight plane: the hold is the `relativeAngle` whose
        // pitch has the solved elevation (with no cant, the elevation relative to the weapon zero).
        const pitch = shot.pitchForElevation(UNew.Radian(totalElevationRad));
        const verticalHold = UNew.Radian(pitch.In(Unit.Radian) - shot.weapon.zeroElevation.In(Unit.Radian));
        const windage = UNew.Radian(point.windage_angle_rad);
        const data = TrajectoryData.fromWasmTrajectoryData(point);

        return [verticalHold, windage, data];
    }

    /**
     * Calculate a target's zero solution and retain its trajectory point.
     *
     * This method automatically initializes the WASM module on first call.
     *
     * @param shot The shot parameters including weapon and ammo data
     * @param targetDistance The distance to the target (number in default units or Distance object)
     * @returns The vertical hold relative to the weapon's zero, the windage
     *      angle, and the trajectory point evaluated by the successful
     *      zero-finding iteration.
     *
     * @example
     * ```typescript
     * const calc = new Calculator();
     * const point = await calc.aimingSolutionForTarget(shot, 1000);
     * ```
     */
    async aimingSolutionForTarget(
        shot: Shot,
        targetDistance: number | Distance
    ): Promise<[Angular, Angular, TrajectoryData]> {
        return this.aim(shot, targetDistance);
    }

    /**
     * Sets the weapon's zero elevation based on the specified zero distance.
     *
     * This method automatically initializes the WASM module on first call.
     * Modifies the shot.weapon.zeroElevation property.
     *
     * @param shot The shot parameters including weapon and ammo data
     * @param zeroDistance The distance at which the weapon should be zeroed
     * @returns The new zero elevation of the weapon
     *
     * @example
     * ```typescript
     * const calc = new Calculator();
     * const zero = await calc.setWeaponZero(shot, 100);
     * console.log(`Zero elevation: ${zero.In(Angular.MOA)} MOA`);
     * ```
     */
    async setWeaponZero(shot: Shot, zeroDistance: number | Distance): Promise<Angular> {
        shot.checkCant(); // fail before solving
        const elevation = await this.barrelElevationForTarget(shot, zeroDistance);
        // `Shot` fires the pitch `zeroElevation + relativeAngle` in the canted sight plane, so the stored zero is the pitch whose
        // elevation is the solver's (the same as the elevation relative to the look angle when there is no cant).
        shot.weapon.zeroElevation = shot.pitchForElevation(UNew.Radian(elevation.rad + shot.lookAngle.rad));
        return shot.weapon.zeroElevation;
    }

    // region Engine API (EngineProtocol of py_ballisticcalc, camelCase)

    /**
     * Relative local-error tolerance of the adaptive methods (CASH_KARP, DOPRI, TSITOURAS), `config.relativeTolerance`
     * (default 1e-6): finite and positive, else an `InvalidArgumentError` ("relative_tolerance must be finite and positive").
     * A fixed-step method does not use it.
     */
    get relativeTolerance(): number {
        return this.config.relativeTolerance ?? cDefaultTolerance;
    }

    set relativeTolerance(value: number) {
        checkRelativeTolerance(value);
        this.config.relativeTolerance = value;
    }

    /**
     * Absolute local-error tolerance of the adaptive methods, `config.absoluteTolerance` (default 1e-6), one scalar for all
     * six state components: finite and non-negative, else an `InvalidArgumentError` ("absolute_tolerance must be finite and
     * non-negative").
     */
    get absoluteTolerance(): number {
        return this.config.absoluteTolerance ?? cDefaultTolerance;
    }

    set absoluteTolerance(value: number) {
        checkAbsoluteTolerance(value);
        this.config.absoluteTolerance = value;
    }

    /** The integration step in seconds: the base step of the method (`DEFAULT_TIME_STEP` of the Python engine) times `config.stepMultiplier` (`get_calc_step`). */
    getCalcStep(): number {
        return (DEFAULT_TIME_STEP[this.method] ?? DEFAULT_TIME_STEP[IntegrationMethod.RK4]) * this.config.stepMultiplier;
    }

    /**
     * The numbers of accepted and rejected steps of the last {@link fire}, as `[accepted, rejected]` (`get_step_stats`): a fixed-step
     * method has no rejected steps. `[0, 0]` before the first call and after a call that failed before it integrated.
     */
    getStepStats(): [number, number] {
        return [this._stepStats[0], this._stepStats[1]];
    }

    /** The steps of the last {@link fire} (`integration_step_count`): the accepted steps of an adaptive method, the steps of a fixed-step one. */
    get integrationStepCount(): number {
        return this._stepStats[0];
    }

    /**
     * Finds the apex of the trajectory: the point where the vertical velocity changes sign (`find_apex`). The minimum velocity of
     * the config does not apply to it, and the config is as it was afterwards.
     *
     * @param shot The shot; its barrel elevation must be above 0 (else an `InvalidArgumentError`)
     * @returns The trajectory point at the apex, flagged `TrajFlag.APEX`
     */
    async findApex(shot: Shot): Promise<TrajectoryData> {
        const engine = await WasmManager.init();
        return TrajectoryData.fromWasmTrajectoryData(
            engine.findApex(shot.toWasmShotProps(this.method, this.config))
        );
    }

    /**
     * Finds the maximum range along the look angle of the shot, and the launch angle that reaches it (`find_max_range`, a
     * golden-section search).
     *
     * @param shot The shot
     * @param angleBracketDeg The launch angles, in degrees, to search in (default `[0, 90]`)
     * @returns The maximum slant range and the launch angle
     */
    async findMaxRange(
        shot: Shot,
        angleBracketDeg: readonly [number, number] = [0, 90]
    ): Promise<[Distance, Angular]> {
        const engine = await WasmManager.init();
        const { max_range_ft, angle_at_max_rad } = engine.findMaxRange(
            shot.toWasmShotProps(this.method, this.config),
            angleBracketDeg[0],
            angleBracketDeg[1]
        );
        return [UNew.Foot(max_range_ft), UNew.Radian(angle_at_max_rad)];
    }

    /**
     * Integrates until the raw step reaches `targetValue` of `key` and returns that step and its full record
     * (`integrate_raw_at`).
     *
     * @param shot The shot
     * @param key What to integrate to: the attribute names of Python's `BaseTrajData` (`"time"`, `"mach"`, `"position.x"`,
     *      `"position.y"`, `"position.z"`, `"velocity.x"`, `"velocity.y"`, `"velocity.z"`), or a {@link BaseTrajDataInterpKey}.
     *      Any other name is an `InvalidArgumentError` ("Cannot interpolate on '...'"; an `AttributeError` in Python).
     * @param targetValue The value of the key, in feet, seconds, feet per second (a Mach number for `"mach"`)
     * @returns The raw step (`time`, `position`, `velocity`, `mach`) and the full trajectory record at it
     * @throws InterceptionError when the trajectory ends before it reaches the value (with the last valid point)
     */
    async integrateRawAt(
        shot: Shot,
        key: string | BaseTrajDataInterpKey,
        targetValue: number
    ): Promise<[BaseTrajData, TrajectoryData]> {
        let k: BaseTrajDataInterpKey;
        if (typeof key === "string") {
            if (!Object.prototype.hasOwnProperty.call(BASE_TRAJ_KEYS, key)) {
                throw new InvalidArgumentError(`Cannot interpolate on '${key}'`);
            }
            k = BASE_TRAJ_KEYS[key];
        } else {
            k = key;
        }
        const engine = await WasmManager.init();
        const { raw_data, full_data } = engine.integrateRawAt(
            shot.toWasmShotProps(this.method, this.config),
            k,
            targetValue
        );
        return [raw_data, TrajectoryData.fromWasmTrajectoryData(full_data)];
    }

    /**
     * The total barrel elevation (look angle included) that hits the sight line at `targetDistance`: Newton's method, Ridder's as
     * the fallback (`zero_angle`). {@link barrelElevationForTarget} is this relative to the look angle.
     *
     * @param shot The shot
     * @param targetDistance The slant distance to the target (number in default units or Distance)
     */
    async zeroAngle(shot: Shot, targetDistance: number | Distance): Promise<Angular> {
        const distance = unitTypeCoerce(targetDistance, Distance, preferredUnits.distance);
        const engine = await WasmManager.init();
        return UNew.Radian(
            engine.findZeroAngle(shot.toWasmShotProps(this.method, this.config), distance.foot)
        );
    }

    /**
     * {@link zeroAngle} and the trajectory point of the successful iteration (`zero_point`): the terminal `RANGE` point, without a
     * final integration. {@link aim} is this relative to the look angle and the weapon zero.
     *
     * @throws SolverRuntimeError when a fast path of the zero search evaluated no point
     */
    async zeroPoint(shot: Shot, targetDistance: number | Distance): Promise<[Angular, TrajectoryData]> {
        const distance = unitTypeCoerce(targetDistance, Distance, preferredUnits.distance);
        const engine = await WasmManager.init();
        return this.zeroPointResult(
            engine.findZeroPoint(shot.toWasmShotProps(this.method, this.config), distance.foot)
        );
    }

    /**
     * The total barrel elevation that hits the sight line at `targetDistance` by Ridder's method only (`find_zero_angle`).
     *
     * @param shot The shot
     * @param targetDistance The slant distance to the target
     * @param lofted `true` for the higher arc that reaches the target (between the elevation of maximum range and 89.9
     *      degrees), `false` (default) for the lower one
     */
    async findZeroAngle(
        shot: Shot,
        targetDistance: number | Distance,
        lofted: boolean = false
    ): Promise<Angular> {
        const distance = unitTypeCoerce(targetDistance, Distance, preferredUnits.distance);
        const engine = await WasmManager.init();
        return UNew.Radian(
            engine.findZeroAngleRidder(
                shot.toWasmShotProps(this.method, this.config),
                distance.foot,
                lofted
            )
        );
    }

    /**
     * {@link findZeroAngle} and the terminal `RANGE` point of its successful iteration (`find_zero_point`).
     *
     * @throws SolverRuntimeError when a fast path of the zero search evaluated no point
     */
    async findZeroPoint(
        shot: Shot,
        targetDistance: number | Distance,
        lofted: boolean = false
    ): Promise<[Angular, TrajectoryData]> {
        const distance = unitTypeCoerce(targetDistance, Distance, preferredUnits.distance);
        const engine = await WasmManager.init();
        return this.zeroPointResult(
            engine.findZeroPointRidder(
                shot.toWasmShotProps(this.method, this.config),
                distance.foot,
                lofted
            )
        );
    }

    private zeroPointResult(result: ZeroPointResult): [Angular, TrajectoryData] {
        if (!result.has_point) {
            throw new SolverRuntimeError("Zero-angle fast path did not evaluate a trajectory point");
        }
        return [UNew.Radian(result.angle_rad), TrajectoryData.fromWasmTrajectoryData(result.point)];
    }

    // endregion

    /**
     * Fires a shot and calculates the complete trajectory.
     *
     * This method automatically initializes the WASM module on first call.
     *
     * @param options Parameters for the shot and trajectory calculation
     * @param options.shot The shot parameters including weapon and ammo data
     * @param options.trajectoryRange The total range of the trajectory
     * @param options.trajectoryStep The step size for trajectory calculations (default: range/10)
     * @param options.timeStep Time step for integration (default: 0)
     * @param options.filterFlags Trajectory data filter flags (default: ALL)
     * @param options.denseOutput Whether to also keep the accepted steps of the integrator (default: false): `HitResult.denseSteps`,
     *     which `HitResult.getAt` interpolates in (time, distance, slant height)
     * @param options.relativeTolerance Relative tolerance of the adaptive methods (CASH_KARP, DOPRI, TSITOURAS) of this call, over `config.relativeTolerance` (default: 1e-6)
     * @param options.absoluteTolerance Absolute tolerance of the adaptive methods of this call, over `config.relativeTolerance` (default: 1e-6)
     * @param options.raiseRangeError Should throw an error on termination (default: false)
     * @returns The complete trajectory result including hit data
     *
     * @example
     * ```typescript
     * const calc = new Calculator();
     *
     * // Simple trajectory
     * const result = await calc.fire({
     *     shot,
     *     trajectoryRange: 1000,
     *     trajectoryStep: 10
     * });
     *
     * // With all options
     * const result = await calc.fire({
     *     shot,
     *     trajectoryRange: 2000,
     *     trajectoryStep: 25,
     *     timeStep: 0.01,
     *     filterFlags: engine._TrajFlag.BASIC,
     *     denseOutput: true
     * });
     *
     * console.log(`Impact velocity: ${result.records[result.records.length - 1].velocity}`);
     * ```
     */
    async fire({
        shot,
        trajectoryRange,
        trajectoryStep = 0.0,
        timeStep = 0.0,
        filterFlags = TrajFlag.RANGE,
        denseOutput = false,
        relativeTolerance,
        absoluteTolerance,
        raiseRangeError = true,
    }: {
        shot: Shot;
        trajectoryRange: number | Distance;
        trajectoryStep?: number | Distance;
        timeStep?: number;
        filterFlags?: TrajFlag;
        denseOutput?: boolean;
        relativeTolerance?: number;
        absoluteTolerance?: number;
        raiseRangeError?: boolean;
    }): Promise<HitResult> {
        // Convert trajectory range to Distance
        const _trajectoryRange = unitTypeCoerce(trajectoryRange, Distance, preferredUnits.distance);

        // Calculate step size (default: same as range to match Python behavior)
        let step: Distance;
        if (!trajectoryStep) {
            step = _trajectoryRange; // Match Python: dist_step = trajectory_range
        } else {
            step = unitTypeCoerce(trajectoryStep, Distance, preferredUnits.distance);
        }

        // Auto-initialize WASM if needed
        const engine = await WasmManager.init();

        // Build trajectory request
        const request: TrajectoryRequest = {
            range_limit_ft: _trajectoryRange.foot,
            range_step_ft: step.foot,
            time_step: timeStep,
            dense_output: denseOutput,
            filter_flags: filterFlags as unknown as _TrajFlag,
            ...(relativeTolerance !== undefined ? { relative_tolerance: relativeTolerance } : {}),
            ...(absoluteTolerance !== undefined ? { absolute_tolerance: absoluteTolerance } : {}),
        };

        // Calculate trajectory
        const wasmShot = shot.toWasmShotProps(this.method, this.config);
        this._stepStats = [0, 0]; // a call that fails before it integrates reports 0
        const hit_out: HitOutput = engine.integrate(wasmShot, request);
        this._stepStats = hit_out.step_stats
            ? [hit_out.step_stats.accepted, hit_out.step_stats.rejected]
            : [hit_out.integration_step_count ?? 0, 0];

        return HitResult.fromWasmHitOutput(shot, hit_out, raiseRangeError, filterFlags, wasmShot);
    }
}
