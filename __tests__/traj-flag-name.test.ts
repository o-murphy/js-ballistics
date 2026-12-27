import { describe, expect, test } from "@jest/globals";
import { TrajFlag, trajFlagName } from "../src";

// Ported from py-ballisticcalc master tests/test_trajectory.py::TestTrajFlagName
describe("trajFlagName", () => {
    test("single and combined flags", () => {
        expect(trajFlagName(TrajFlag.NONE)).toBe("NONE");
        expect(trajFlagName(TrajFlag.ZERO_UP)).toBe("ZERO_UP");
        expect(trajFlagName(TrajFlag.ZERO_DOWN)).toBe("ZERO_DOWN");
        expect(trajFlagName(TrajFlag.ZERO)).toBe("ZERO");
        const s = trajFlagName(TrajFlag.ZERO | TrajFlag.APEX | TrajFlag.MACH);
        expect(s).toContain("ZERO");
        expect(s).toContain("APEX");
        expect(s).toContain("MACH");
        expect(s).not.toContain("ZERO_UP");
        expect(s).not.toContain("ZERO_DOWN");
    });

    test("combined names are joined in bit order, as Python's TrajFlag.name", () => {
        expect(trajFlagName(TrajFlag.ZERO | TrajFlag.APEX | TrajFlag.MACH)).toBe("ZERO|MACH|APEX");
        expect(trajFlagName(TrajFlag.RANGE | TrajFlag.MACH)).toBe("MACH|RANGE");
    });

    test("unknown flag returns UNKNOWN", () => {
        expect(trajFlagName(1 << 10)).toBe("UNKNOWN");
    });
});
