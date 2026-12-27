/** `pytest.approx` for the ported tests: the same tolerance rule (abs alone, rel alone with the 1e-12 floor, both = the larger). */
import { expect } from "@jest/globals";

export function tolerance(expected: number, abs?: number, rel?: number): number {
    if (rel === undefined && abs !== undefined) return abs;
    const relTol = (rel ?? 1e-6) * Math.abs(expected);
    return Math.max(relTol, abs ?? 1e-12);
}

export function isApprox(actual: number, expected: number, abs?: number, rel?: number): boolean {
    if (actual === expected) return true;
    if (!Number.isFinite(actual) || !Number.isFinite(expected)) return false;
    return Math.abs(actual - expected) <= tolerance(expected, abs, rel);
}

/** `assert actual == pytest.approx(expected, abs=, rel=)`; the failure shows both values and the tolerance. */
export function expectApprox(actual: number, expected: number, opts: { abs?: number; rel?: number } = {}, label = ""): void {
    const tol = tolerance(expected, opts.abs, opts.rel);
    const ok = isApprox(actual, expected, opts.abs, opts.rel);
    expect({ label, actual, expected, tol, ok }).toEqual({ label, actual, expected, tol, ok: true });
}
