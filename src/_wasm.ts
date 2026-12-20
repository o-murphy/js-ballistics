/**
 * WASM Module Manager
 *
 * Centralized singleton manager for the BCLIBC WebAssembly module.
 *
 * Usage:
 * ```typescript
 * import { WasmManager } from './_wasm';
 * await WasmManager.init();
 * const bclibc = WasmManager.get();
 * ```
 */

import wasmBase64 from "@wasm/bclibc";
import { instantiate } from "./wasm/bclibc";
import type {
    MainModule as BCLIBC,
    _TrajFlag,
    _IntegrationMethod,
    _TerminationReason,
    _BaseTrajDataInterpKey,
} from "./wasm/types";

// Export all raw types of the module
export type * from "./wasm/types";

let bclibcReady: Promise<BCLIBC> | null = null;
let instance: BCLIBC | null = null;

/**
 * Initializes the WASM module: instantiates the bare WebAssembly module of bclibc (it imports nothing and has its
 * own memory), once.
 */
export const loadBclibc = (): Promise<BCLIBC> => {
    if (!bclibcReady) {
        bclibcReady = instantiate(wasmBase64).then((module) => {
            instance = module;
            return module;
        });
    }
    return bclibcReady;
};

/**
 * Singleton Manager for BCLIBC WASM
 */
export const WasmManager = {
    init: loadBclibc,
    get: (): BCLIBC => {
        if (!instance) {
            throw new Error(
                "BCLIBC_WasmManager: WASM module not initialized. Call await WasmManager.init() first."
            );
        }
        return instance;
    },
};

/**
 * Ballistic Solver Integration Methods
 */
export const IntegrationMethod = {
    RK4: 0 as _IntegrationMethod,
    EULER: 1 as _IntegrationMethod,
    VELOCITY_VERLET: 2 as _IntegrationMethod,
    CASH_KARP: 3 as _IntegrationMethod,
    DOPRI: 4 as _IntegrationMethod,
    TSITOURAS: 5 as _IntegrationMethod,
} as const;

/**
 * Trajectory Data Flags
 */
export const TrajFlag = {
    NONE: 0 as _TrajFlag,
    ZERO_UP: 1 as _TrajFlag,
    ZERO_DOWN: 2 as _TrajFlag,
    ZERO: 3 as _TrajFlag, // ZERO_UP | ZERO_DOWN
    MACH: 4 as _TrajFlag,
    RANGE: 8 as _TrajFlag,
    APEX: 16 as _TrajFlag,
    ALL: 31 as _TrajFlag,
    MRT: 32 as _TrajFlag,
} as const;

/**
 * Keys of the raw trajectory step (`BaseTrajData`) that `Calculator.integrateRawAt` can integrate to, by the number the module
 * takes. `Calculator.integrateRawAt` also takes them by the attribute names of py_ballisticcalc (`"time"`, `"position.x"`, ...).
 */
export const BaseTrajDataInterpKey = {
    TIME: 0 as _BaseTrajDataInterpKey,
    MACH: 1 as _BaseTrajDataInterpKey,
    POS_X: 2 as _BaseTrajDataInterpKey,
    POS_Y: 3 as _BaseTrajDataInterpKey,
    POS_Z: 4 as _BaseTrajDataInterpKey,
    VEL_X: 5 as _BaseTrajDataInterpKey,
    VEL_Y: 6 as _BaseTrajDataInterpKey,
    VEL_Z: 7 as _BaseTrajDataInterpKey,
} as const;

/**
 * Trajectory Termination Reasons
 */
export const TerminationReason = {
    NO_TERMINATE: 0 as _TerminationReason,
    TARGET_RANGE_REACHED: 1 as _TerminationReason,
    MINIMUM_VELOCITY_REACHED: 2 as _TerminationReason,
    MAXIMUM_DROP_REACHED: 3 as _TerminationReason,
    MINIMUM_ALTITUDE_REACHED: 4 as _TerminationReason,
    HANDLER_REQUESTED_STOP: 5 as _TerminationReason,
} as const;

// Clean type exports for TypeScript
export type IntegrationMethod = _IntegrationMethod;
export type TrajFlag = _TrajFlag;
export type TerminationReason = _TerminationReason;
export type BaseTrajDataInterpKey = _BaseTrajDataInterpKey;

export type Config = import("./wasm/types")._Config;
export type HitOutput = import("./wasm/types")._HitOutput;
export type TrajectoryRequest = import("./wasm/types")._TrajectoryRequest;
export type BaseTrajData = import("./wasm/types")._BaseTrajData;
export type ShotPropsInput = import("./wasm/types")._ShotPropsInput;
export type ZeroPointResult = import("./wasm/types")._ZeroPointResult;
