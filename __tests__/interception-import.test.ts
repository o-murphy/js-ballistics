/**
 * The last valid point of an InterceptionError is a real TrajectoryData whatever was imported first: this file imports the
 * wasm layer only (src/wasm), never src/index, src/trajectory_data or src/shot, before the module is instantiated.
 */

import { test, expect } from "@jest/globals";
import wasmBase64 from "@wasm/bclibc";
import { InterceptionError } from "../src/exceptions";
import { instantiate } from "../src/wasm/bclibc";
import { plainShot } from "./_rawShot";
import { describeWasm } from "./wasmAvailable";

describeWasm("InterceptionError.lastData, with only the wasm layer imported", () => {
    test("is [BaseTrajData, TrajectoryData] whatever the import order", async () => {
        const bclibc = await instantiate(wasmBase64);
        let caught: unknown;
        try {
            bclibc.integrateRawAt(plainShot(), bclibc._BaseTrajDataInterpKey.POS_X, 1e9);
        } catch (e) {
            caught = e;
        }
        expect(caught).toBeInstanceOf(InterceptionError);
        const [raw, full] = (caught as InterceptionError).lastData as unknown as [
            Record<string, unknown>,
            Record<string, unknown>,
        ];
        const { TrajectoryData } = await import("../src/trajectory_data");
        expect(raw.position).toBeDefined();
        expect(full).toBeInstanceOf(TrajectoryData);
        expect((full as unknown as InstanceType<typeof TrajectoryData>).time).toBeGreaterThan(0);
    });
});
