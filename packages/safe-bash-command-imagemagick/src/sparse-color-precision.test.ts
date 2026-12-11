import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

    for (const target of ["-", "out.dat"]) {
        it.each([
            { precision: ["-precision", "3"], color: "67.1%,7.11%,33.8%" },
            { precision: ["-precision", "9"], color: "67.1107042%,7.1107042%,33.7773709%" },
            { precision: [], color: "67.1107%,7.1107%,33.7774%" }
        ])(`honors sparse-color precision (sync, ${target}): $precision`, async ({ precision, color }) => {

            const files = new Map<string, Uint8Array>();
            const argv = [...precision, "-size", "2x1", "xc:#abcd12345678", "-depth", "16", `sparse-color:${target}`];
            const expected = `0,0,srgb(${color}) 1,0,srgb(${color}) `;

            const result = runConvertCliSync(argv, files);
            expect({ ...result, stdout: result.stdout, stderr: result.stderr })
                .toEqual({ exitCode: 0, stdout: target === "-" ? expected : "", stderr: "" });
            if (target !== "-") expect(new TextDecoder().decode(files.get(target))).toBe(expected);
        });
    }
