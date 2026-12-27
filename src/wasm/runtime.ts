/**
 * The module of bclibc, instantiated and checked: its exports, the layout of its structs, and the marshalling of the
 * arguments into its memory and of the results back (shot, config, records). The engine and the trajectory sequence
 * (`engine.ts`) are made on it.
 */

import {
    Arena,
    BclibcExports,
    errorFromStatus,
    Layout,
    Memory,
    readBaseTrajRecord,
    readTrajRecord,
    Status,
    verifyAbi,
} from "./abi";
import type { _BaseTrajData, _Config, _ShotPropsInput, _TrajectoryData } from "./types";

export class Runtime {
    readonly memory: Memory;
    readonly L: Layout;

    /** Version rule and layout rule of the C ABI v3, before anything else is called (throws `AbiMismatchError`). */
    constructor(readonly ex: BclibcExports) {
        this.memory = new Memory(ex);
        this.L = verifyAbi(ex);
    }

    /**
     * Throws what a call returned, unless it returned OK (any other value, the reserved 5 and unknown codes included,
     * is an error). `strip`: the message loses the core's kind prefix (the `engine_*` operations only).
     */
    check(arena: Arena, errPtr: number, status: number, strip = false): void {
        if (status !== Status.OK)
            throw errorFromStatus(arena.view(), errPtr, this.L, { strip, status });
    }

    // --- writing -----------------------------------------------------------------------------------------------

    writeConfig(view: DataView, at: number, config: _Config): void {
        const c = this.L.config;
        view.setFloat64(at + c.cStepMultiplier, config.stepMultiplier, true);
        view.setFloat64(at + c.cZeroFindingAccuracy, config.zeroFindingAccuracy, true);
        view.setFloat64(at + c.cMinimumVelocity, config.minimumVelocity, true);
        view.setFloat64(at + c.cMaximumDrop, config.maximumDrop, true);
        view.setInt32(at + c.cMaxIterations, config.maxIterations, true);
        view.setFloat64(at + c.cGravityConstant, config.gravityConstant, true);
        view.setFloat64(at + c.cMinimumAltitude, config.minimumAltitude, true);
    }

    /**
     * A `BCLIBCFFI_Shot` (the shot in natural units). In ABI v3 the shot carries no config and no method (engine state:
     * `BCLIBCFFI_engine_set_config` / `engine_set_method`), and has `calc_step` (NaN: the method default times
     * `cStepMultiplier`, resolved by `engine_set_shot` with the method and config that are set at that moment).
     */
    writeShot(arena: Arena, props: _ShotPropsInput): number {
        const L = this.L;
        const table = Array.isArray(props.drag_table) ? props.drag_table : [];
        const winds = Array.isArray(props.winds) ? props.winds : [];
        const ptr = arena.alloc(L.shot.size);
        const mach = arena.alloc(table.length * 8);
        const cd = arena.alloc(table.length * 8);
        const windsPtr = arena.alloc(winds.length * L.wind.size);
        const v = arena.view(); // after the allocations: they may have grown the memory

        table.forEach((p, i) => {
            v.setFloat64(mach + i * 8, p.Mach, true);
            v.setFloat64(cd + i * 8, p.CD, true);
        });
        winds.forEach((w, i) => {
            const at = windsPtr + i * L.wind.size;
            v.setFloat64(at + L.wind.velocity_fps, w.velocity_fps, true);
            v.setFloat64(at + L.wind.direction_from_rad, w.direction_from_rad, true);
            v.setFloat64(at + L.wind.until_distance_ft, w.until_distance_ft, true);
            v.setFloat64(at + L.wind.max_distance_ft, w.MAX_DISTANCE_FEET, true);
        });

        const s = L.shot;
        const doubles: [number, number][] = [
            [s.bc, props.bc],
            [s.weight_grain, props.weight_grain],
            [s.diameter_inch, props.diameter_inch],
            [s.length_inch, props.length_inch],
            [s.muzzle_velocity_fps, props.muzzle_velocity_fps],
            [s.sight_height_ft, props.sight_height_ft],
            [s.twist_inch, props.twist_inch],
            [s.temp_c, props.temp_c],
            [s.pressure_hpa, props.pressure_hpa],
            [s.altitude_ft, props.altitude_ft],
            [s.humidity, props.humidity],
            [s.look_angle_rad, props.look_angle_rad],
            [s.barrel_elevation_rad, props.barrel_elevation_rad],
            [s.barrel_azimuth_rad, props.barrel_azimuth_rad],
            [s.cant_angle_rad, props.cant_angle_rad],
            [s.latitude_deg, props.latitude_deg],
            [s.azimuth_deg, props.azimuth_deg],
        ];
        for (const [offset, value] of doubles) v.setFloat64(ptr + offset, value, true);
        v.setUint32(ptr + s.mach_data, mach, true); // pointers are 4 bytes in wasm32
        v.setUint32(ptr + s.cd_data, cd, true);
        v.setInt32(ptr + s.drag_table_size, table.length, true);
        v.setUint32(ptr + s.winds, windsPtr, true);
        v.setInt32(ptr + s.wind_count, winds.length, true);
        v.setFloat64(ptr + s.calc_step, Number.NaN, true); // <= 0 or NaN: the method default times cStepMultiplier
        return ptr;
    }

    writeTraj(v: DataView, at: number, d: _TrajectoryData): void {
        const t = this.L.traj;
        v.setFloat64(at + t.time, d.time, true);
        v.setFloat64(at + t.distance_ft, d.distance_ft, true);
        v.setFloat64(at + t.velocity_fps, d.velocity_fps, true);
        v.setFloat64(at + t.mach, d.mach, true);
        v.setFloat64(at + t.height_ft, d.height_ft, true);
        v.setFloat64(at + t.slant_height_ft, d.slant_height_ft, true);
        v.setFloat64(at + t.drop_angle_rad, d.drop_angle_rad, true);
        v.setFloat64(at + t.windage_ft, d.windage_ft, true);
        v.setFloat64(at + t.windage_angle_rad, d.windage_angle_rad, true);
        v.setFloat64(at + t.slant_distance_ft, d.slant_distance_ft, true);
        v.setFloat64(at + t.angle_rad, d.angle_rad, true);
        v.setFloat64(at + t.density_ratio, d.density_ratio, true);
        v.setFloat64(at + t.drag, d.drag, true);
        v.setFloat64(at + t.energy_ft_lb, d.energy_ft_lb, true);
        v.setFloat64(at + t.ogw_lb, d.ogw_lb, true);
        v.setInt32(at + t.flag, d.flag, true);
    }

    writeBaseTraj(v: DataView, at: number, d: _BaseTrajData): void {
        const b = this.L.baseTraj;
        v.setFloat64(at + b.time, d.time, true);
        v.setFloat64(at + b.px, d.px, true);
        v.setFloat64(at + b.py, d.py, true);
        v.setFloat64(at + b.pz, d.pz, true);
        v.setFloat64(at + b.vx, d.vx, true);
        v.setFloat64(at + b.vy, d.vy, true);
        v.setFloat64(at + b.vz, d.vz, true);
        v.setFloat64(at + b.mach, d.mach, true);
    }

    /**
     * The steps as an array in the arena. Never a null pointer, not even for no steps: the span calls answer a NULL
     * `steps` with an invalid-argument error, and a count below 3 (0 included) with the "fewer than 3 steps" domain error.
     */
    writeSteps(arena: Arena, steps: _BaseTrajData[]): number {
        const size = this.L.baseTraj.size;
        const ptr = arena.alloc(Math.max(steps.length, 1) * size);
        const v = arena.view(); // after the allocation: it may have grown the memory
        steps.forEach((step, i) => this.writeBaseTraj(v, ptr + i * size, step));
        return ptr;
    }

    // --- reading -----------------------------------------------------------------------------------------------

    readTraj(v: DataView, at: number): _TrajectoryData {
        return readTrajRecord(v, at, this.L);
    }

    readBaseTraj(v: DataView, at: number): _BaseTrajData {
        return readBaseTrajRecord(v, at, this.L);
    }

    /** `count` rows of `size` bytes at `at`, read with `read`: copied out of the module's memory into JavaScript objects. */
    readRows<T>(
        v: DataView,
        at: number,
        count: number,
        size: number,
        read: (v: DataView, at: number) => T
    ): T[] {
        const rows: T[] = [];
        if (!at || count <= 0) return rows;
        for (let i = 0; i < count; i++) rows.push(read(v, at + i * size));
        return rows;
    }
}
