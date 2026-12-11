import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

const header = "6661726266656c640000000200000001";
const payload = "1234abcd8001000080011235cdef8000";

    // Q16-HDRI: farbfeld stores alpha even when pixel blending is disabled.
    it.each([
        ["deactivate", payload],
        ["discrete", payload],
        ["associate", "00000000000000004001091b66f88000"],
        ["disassociate", "ffffffffffff0000ffff246affff8000"],
        ["activate", payload],
        ["off", "1234abcd8001ffff80011235cdefffff"],
        ["opaque", "1234abcd8001ffff80011235cdefffff"],
        ["transparent", "1234abcd8001000080011235cdef0000"]
    ])(`sync: farbfeld preserves the alpha state after %s`, async (mode, expected) => {
        const input = Buffer.from(header + payload, "hex");
        const files = new Map<string, Uint8Array>([["/in.ff", input]]);

        const argv = ["/in.ff", "-alpha", mode, "-write", "/copy.ff", "ff:-"];

        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const copy = files.get("/copy.ff")!;
        const output = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : undefined;
        expect(Buffer.from(copy).toString("hex")).toBe(header + expected);
        expect(output).toBeInstanceOf(Uint8Array);
        expect(Buffer.from(output!).toString("hex")).toBe(header + expected);
    });
