/**
 * The wall-clock bound of tests/time_bound.py. A synchronous call into the WebAssembly module cannot be interrupted (no SIGALRM),
 * so the bound is checked when the call returns: a hang still hangs the run (jest's own timeout fires only afterwards), but a call
 * that took longer than the bound fails the test.
 */
export class Hang extends Error {}

export async function runWithTimeBound<T>(seconds: number, fn: () => Promise<T>): Promise<T> {
    const start = performance.now();
    const result = await fn();
    const elapsed = (performance.now() - start) / 1000;
    if (elapsed > seconds) throw new Hang(`did not finish in ${seconds} s (took ${elapsed.toFixed(1)} s)`);
    return result;
}
