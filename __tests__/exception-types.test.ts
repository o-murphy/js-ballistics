/**
 * Exception Type Verification Test
 *
 * The status codes of the C ABI become the exception types of src/exceptions.ts.
 */

import { describe, test, expect } from "@jest/globals";
import { WasmManager } from "../src/_wasm";
import {
    SolverRuntimeError,
    ZeroFindingError,
    OutOfRangeError,
    InterceptionError,
    BclibcError,
    DomainError,
    InvalidArgumentError,
    OutOfBoundsError,
} from "../src/exceptions";
import { errorFromStatus, EXPECTED_LAYOUT, parseLayout, Status } from "../src/wasm/abi";
import { testWasm } from "./wasmAvailable";
import { plainShot } from "./_rawShot";

// A BCLIBCFFI_Error in memory, by the layout of ABI v3 (wasm32).
const layout = parseLayout(EXPECTED_LAYOUT);
// 5 is reserved in v3 (the catch-all of the removed v2 API): never returned, an error of the most general kind if seen.
const RESERVED_STATUS = 5;

function errorOf(code: number, message: string, f64: [number, number, number] = [0, 0, 0], i32 = 0): Error {
    const buffer = new ArrayBuffer(layout.error.size);
    const view = new DataView(buffer);
    view.setInt32(layout.error.code, code, true);
    new TextEncoder().encodeInto(message, new Uint8Array(buffer, layout.error.message, 512));
    f64.forEach((x, i) => view.setFloat64(layout.error.f64_0 + i * 8, x, true));
    view.setInt32(layout.error.i32_0, i32, true);
    return errorFromStatus(view, 0, layout);
}

describe("Exception Type Conversion", () => {
    test("SolverRuntimeError", () => {
        const e = errorOf(Status.SOLVER_RUNTIME, "solver failed");
        expect(e).toBeInstanceOf(SolverRuntimeError);
        expect(e.name).toBe("SolverRuntimeError");
        expect(e.message).toContain("solver failed");
    });

    test("OutOfRangeError keeps the fields of the C++ exception", () => {
        const e = errorOf(Status.OUT_OF_RANGE, "too far", [1000.5, 900.25, 0.125]);
        expect(e).toBeInstanceOf(OutOfRangeError);
        expect(e).toBeInstanceOf(SolverRuntimeError);
        expect(e.name).toBe("OutOfRangeError");
        expect(e).toMatchObject({ requestedDistanceFt: 1000.5, maxRangeFt: 900.25, lookAngleRad: 0.125 });
    });

    test("ZeroFindingError keeps the fields of the C++ exception", () => {
        const e = errorOf(Status.ZERO_FINDING, "no zero", [0.5, 0.0123, 0], 17);
        expect(e).toBeInstanceOf(ZeroFindingError);
        expect(e.name).toBe("ZeroFindingError");
        expect(e).toMatchObject({ zeroFindingError: 0.5, lastBarrelElevationRad: 0.0123, iterationsCount: 17 });
    });

    test("InterceptionError", () => {
        const e = errorOf(Status.INTERCEPTION, "no intercept");
        expect(e).toBeInstanceOf(InterceptionError);
        expect(e.name).toBe("InterceptionError");
    });

    test("the kinds that are not a solver's (bclibc 2.2) have types of their own", () => {
        const domain = errorOf(Status.DOMAIN, "two equal keys", [3.5, 3.5, 0]);
        expect(domain).toBeInstanceOf(DomainError);
        expect(domain).toBeInstanceOf(BclibcError);
        expect(domain).not.toBeInstanceOf(SolverRuntimeError);
        expect(domain).toMatchObject({ name: "DomainError", kind: "domain", code: 6, lhs: 3.5, rhs: 3.5 });

        const invalid = errorOf(Status.INVALID_ARGUMENT, "bad tolerance");
        expect(invalid).toBeInstanceOf(InvalidArgumentError);
        expect(invalid).toMatchObject({ name: "InvalidArgumentError", kind: "invalidArgument", code: 7 });

        const bounds = errorOf(Status.OUT_OF_BOUNDS, "beyond the stream", [1e6, 0, 12.5]);
        expect(bounds).toBeInstanceOf(OutOfBoundsError);
        expect(bounds).toMatchObject({
            name: "OutOfBoundsError",
            kind: "outOfBounds",
            code: 8,
            requestedValue: 1e6,
            minimumValue: 0,
            maximumValue: 12.5,
        });

        for (const [status, kind] of [
            [Status.LOGIC, "logic"],
            [Status.RUNTIME, "runtime"],
        ] as const) {
            const e = errorOf(status, "inside");
            expect(e).toBeInstanceOf(BclibcError);
            expect(e).toMatchObject({ name: "BclibcError", kind, code: status, message: "inside" });
        }
    });

    test("any other status is a plain Error, with the message", () => {
        const e = errorOf(RESERVED_STATUS, "something else");
        expect(e).toBeInstanceOf(Error);
        expect(e).not.toBeInstanceOf(SolverRuntimeError);
        expect(e.message).toBe("something else");
        expect(errorOf(99, "unknown code").message).toBe("unknown code");
    });

    test("a message of the whole 512 bytes has no terminator to look for", () => {
        expect(errorOf(RESERVED_STATUS, "x".repeat(512)).message).toHaveLength(512);
    });

    testWasm("OutOfRangeError comes out of the module", async () => {
        const bclibc = await WasmManager.init();
        let caught: unknown;
        try {
            // Beyond the maximum range. Newton's method cannot converge on a target the shot never reaches, and
            // Ridder's method, which takes over, says so. (This used to come out as a plain SolverRuntimeError:
            // the first shot of Newton's method ended short of the target, which no fallback caught.)
            bclibc.findZeroAngle(plainShot(), 60000);
        } catch (error) {
            caught = error;
        }
        expect(caught).toBeInstanceOf(OutOfRangeError);
        expect(caught).toBeInstanceOf(SolverRuntimeError); // an OutOfRangeError is a SolverRuntimeError
        expect((caught as Error).name).toBe("OutOfRangeError");
        const e = caught as OutOfRangeError;
        expect(e.requestedDistanceFt).toBeCloseTo(60000, 6);
        expect(e.maxRangeFt).toBeGreaterThan(0);
        expect(e.maxRangeFt).toBeLessThan(60000);
    });

    testWasm("InterceptionError comes out of the module", async () => {
        const bclibc = await WasmManager.init();
        expect(() => bclibc.integrateRawAt(plainShot(), bclibc._BaseTrajDataInterpKey.POS_X, 1e9)).toThrow(
            InterceptionError
        );
    });
});
