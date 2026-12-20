/**
 * The functions of bclibc's flat C ABI as the JavaScript module the library uses (`MainModule`): the marshalling
 * of the arguments into the module's memory, the calls, and the results read back.
 */

import { BclibcExports, decodeBase64, registerTrajectoryDataFactory, toInt32 } from "./abi";
import { ALLOWED_ZERO_ERROR_FEET, APEX_IS_MAX_RANGE_RADIANS, withEngine } from "./engine";
import { Runtime } from "./runtime";
import type {
    _BaseTrajData,
    _HitOutput,
    _Interception,
    _MaxRangeResult,
    _ShotPropsInput,
    _TrajectoryData,
    _TrajectoryRequest,
    _ZeroPointResult,
    MainModule,
} from "./types";

/** The module of bclibc, instantiated: no imports, its own memory. */
export async function instantiate(base64: string): Promise<MainModule> {
    const bytes = decodeBase64(base64);
    const { instance } = await WebAssembly.instantiate(bytes as BufferSource, {});
    const ex = instance.exports as unknown as BclibcExports;
    ex._initialize?.(); // a reactor: the static initializers run here, once
    // The last valid point of an InterceptionError is a TrajectoryData, whatever was imported first: that file imports this
    // package (a static import back would be a cycle), so it is loaded here, when a module is made, and registered.
    const { TrajectoryData } = await import("../trajectory_data");
    registerTrajectoryDataFactory((raw) => TrajectoryData.fromWasmTrajectoryData(raw as unknown as _TrajectoryData));
    return moduleOn(new Runtime(ex));
}

/** The module the library uses, on a runtime that is already checked (the tests make it on a runtime whose calls are spied). */
export function moduleOn(rt: Runtime): MainModule {
    return new Bclibc(rt).module();
}

/**
 * The functions of the module that take a shot (`MainModule`): each one runs on an engine of its own, made for the call and
 * closed after it (`withEngine`), so no state of one call is seen by the next.
 */
class Bclibc {
    private readonly ex: BclibcExports;

    constructor(private readonly rt: Runtime) {
        this.ex = rt.ex;
    }

    private findApex = (shot: _ShotPropsInput): _TrajectoryData =>
        withEngine(this.rt, (engine) => engine.findApex(shot));

    private findMaxRange = (shot: _ShotPropsInput, lowAngleDeg: number, highAngleDeg: number): _MaxRangeResult =>
        withEngine(this.rt, (engine) => engine.findMaxRange(shot, lowAngleDeg, highAngleDeg));

    private findZeroAngle = (shot: _ShotPropsInput, distanceFt: number): number =>
        withEngine(this.rt, (engine) => engine.findZeroAngle(shot, distanceFt));

    private findZeroPoint = (shot: _ShotPropsInput, distanceFt: number): _ZeroPointResult =>
        withEngine(this.rt, (engine) => engine.findZeroPoint(shot, distanceFt));

    private findZeroAngleRidder = (shot: _ShotPropsInput, distanceFt: number, lofted: boolean): number =>
        withEngine(this.rt, (engine) => engine.findZeroAngleRidder(shot, distanceFt, lofted));

    private findZeroPointRidder = (shot: _ShotPropsInput, distanceFt: number, lofted: boolean): _ZeroPointResult =>
        withEngine(this.rt, (engine) => engine.findZeroPointRidder(shot, distanceFt, lofted));

    private integrate = (shot: _ShotPropsInput, request: _TrajectoryRequest): _HitOutput =>
        withEngine(this.rt, (engine) => engine.integrate(shot, request));

    private integrateRawAt = (shot: _ShotPropsInput, key: _BaseTrajDataInterpKeyValue, targetValue: number): _Interception =>
        withEngine(this.rt, (engine) => engine.integrateAt(shot, key, targetValue));

    private trajectoryDataFromStep = (shot: _ShotPropsInput, step: _BaseTrajData, flag: number): _TrajectoryData =>
        withEngine(this.rt, (engine) => engine.trajectoryDataFromBase(shot, step, flag));

    /** The step where `key` reaches `value` in `steps` (a copy the caller holds): the span form of the sequence call. */
    private denseGetAt = (steps: _BaseTrajData[], key: number, value: number, startFromTime: number): _BaseTrajData =>
        this.rt.memory.withArena((arena) => {
            const { ex, L } = this.rt;
            const stepsPtr = this.rt.writeSteps(arena, steps);
            const out = arena.alloc(L.baseTraj.size);
            const err = arena.alloc(L.error.size);
            this.rt.check(
                arena,
                err,
                ex.BCLIBCFFI_traj_get_at(stepsPtr, steps.length, toInt32("key", key), value, startFromTime, out, err)
            );
            return this.rt.readBaseTraj(arena.view(), out);
        });

    private denseGetAtSlantHeight = (steps: _BaseTrajData[], lookAngleRad: number, value: number): _BaseTrajData =>
        this.rt.memory.withArena((arena) => {
            const { ex, L } = this.rt;
            const stepsPtr = this.rt.writeSteps(arena, steps);
            const out = arena.alloc(L.baseTraj.size);
            const err = arena.alloc(L.error.size);
            this.rt.check(
                arena,
                err,
                ex.BCLIBCFFI_traj_get_at_slant_height(stepsPtr, steps.length, lookAngleRad, value, out, err)
            );
            return this.rt.readBaseTraj(arena.view(), out);
        });

    private interpolateTrajectoryData = (
        key: number,
        value: number,
        p0: _TrajectoryData,
        p1: _TrajectoryData,
        p2: _TrajectoryData,
        flag: number,
        method: number
    ): _TrajectoryData =>
        this.rt.memory.withArena((arena) => {
            // int32 arguments: one that does not fit is a RangeError, never wrapped around to another key or method
            const [k, f, m] = [toInt32("key", key), toInt32("flag", flag), toInt32("method", method)];
            const size = this.rt.L.traj.size;
            const [a, b, c, out] = [arena.alloc(size), arena.alloc(size), arena.alloc(size), arena.alloc(size)];
            const err = arena.alloc(this.rt.L.error.size);
            const w = arena.view();
            this.rt.writeTraj(w, a, p0);
            this.rt.writeTraj(w, b, p1);
            this.rt.writeTraj(w, c, p2);
            this.rt.check(
                arena,
                err,
                this.ex.BCLIBCFFI_interpolate_trajectory_data(k, value, a, b, c, f, m, out, err)
            );
            return this.rt.readTraj(arena.view(), out);
        });

    private interpolate2pt = (x: number, x0: number, y0: number, x1: number, y1: number): number =>
        this.rt.memory.withArena((arena) => {
            const out = arena.alloc(8);
            const err = arena.alloc(this.rt.L.error.size);
            this.rt.check(arena, err, this.ex.BCLIBCFFI_interpolate_2pt(x, x0, y0, x1, y1, out, err));
            return arena.view().getFloat64(out, true);
        });

    /** The module the library uses. */
    module(): MainModule {
        const ex = this.ex;
        return {
            _InterpMethod: { PCHIP: 0, LINEAR: 1 },
            _TerminationReason: {
                NO_TERMINATE: 0,
                TARGET_RANGE_REACHED: 1,
                MINIMUM_VELOCITY_REACHED: 2,
                MAXIMUM_DROP_REACHED: 3,
                MINIMUM_ALTITUDE_REACHED: 4,
                HANDLER_REQUESTED_STOP: 5,
            },
            _TrajFlag: { NONE: 0, ZERO_UP: 1, ZERO_DOWN: 2, ZERO: 3, MACH: 4, RANGE: 8, APEX: 16, ALL: 31, MRT: 32 },
            _IntegrationMethod: { RK4: 0, EULER: 1, VELOCITY_VERLET: 2, CASH_KARP: 3, DOPRI: 4, TSITOURAS: 5 },
            _BaseTrajDataInterpKey: { TIME: 0, POS_X: 2, POS_Y: 3, POS_Z: 4, VEL_X: 5, VEL_Y: 6, VEL_Z: 7, MACH: 1 },
            _TrajectoryDataInterpKey: {
                TIME: 0,
                DISTANCE: 1,
                VELOCITY: 2,
                MACH: 3,
                HEIGHT: 4,
                SLANT_HEIGHT: 5,
                DROP_ANGLE: 6,
                WINDAGE: 7,
                WINDAGE_ANGLE: 8,
                SLANT_DISTANCE: 9,
                ANGLE: 10,
                DENSITY_RATIO: 11,
                DRAG: 12,
                ENERGY: 13,
                OGW: 14,
                FLAG: 15,
            },
            APEX_IS_MAX_RANGE_RADIANS,
            ALLOWED_ZERO_ERROR_FEET,
            interpolateTrajectoryData: this.interpolateTrajectoryData,
            getCorrection: (distanceFt, offsetFt) => ex.BCLIBCFFI_get_correction(distanceFt, offsetFt),
            calculateEnergy: (weight, velocity) => ex.BCLIBCFFI_calculate_energy(weight, velocity),
            calculateOgw: (weight, velocity) => ex.BCLIBCFFI_calculate_ogw(weight, velocity),
            hermite: (x, xk, xk1, yk, yk1, mk, mk1) => ex.BCLIBCFFI_hermite(x, xk, xk1, yk, yk1, mk, mk1),
            interpolate3pt: (x, x0, x1, x2, y0, y1, y2) => ex.BCLIBCFFI_interpolate_3pt(x, x0, x1, x2, y0, y1, y2),
            interpolate2pt: this.interpolate2pt,
            findApex: this.findApex,
            findMaxRange: this.findMaxRange,
            findZeroAngle: this.findZeroAngle,
            findZeroPoint: this.findZeroPoint,
            findZeroAngleRidder: this.findZeroAngleRidder,
            findZeroPointRidder: this.findZeroPointRidder,
            integrateRawAt: this.integrateRawAt,
            integrate: this.integrate,
            denseGetAt: this.denseGetAt,
            denseGetAtSlantHeight: this.denseGetAtSlantHeight,
            trajectoryDataFromStep: this.trajectoryDataFromStep,
        };
    }
}

type _BaseTrajDataInterpKeyValue = MainModule["_BaseTrajDataInterpKey"][keyof MainModule["_BaseTrajDataInterpKey"]];
