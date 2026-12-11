import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

const input = Buffer.from("50360a3220310a3235350a0a141e5a6e82", "hex");

// ImageMagick 7.1.2-35 Q16-HDRI, requested depth 12, MSB output.
const fixtures = [
    { coder: "rgb", floating: true, hex: "29082d042f8835a536e63814" },
    { coder: "rgba", floating: true, hex: "29082d042f88380035a536e638143800" },
    { coder: "bgr", floating: true, hex: "2f882d042908381436e635a5" },
    { coder: "bgra", floating: true, hex: "2f882d0429083800381436e635a53800" },
    { coder: "rgb", floating: false, hex: "0a11411e25a56e6828" },
];

    for (const endian of ["MSB", "LSB"]) {
        it.each(fixtures)(`sync, ${endian}: depth 12 $coder, floating=$floating`, async ({ coder, floating, hex }) => {

            const files = new Map([["/in.ppm", input]]);

            const args = ["/in.ppm", "-alpha", "set", "-channel", "A", "-evaluate", "set", "50%", "+channel",
                "-depth", "12", "-endian", endian, ...(floating ? ["-define", "quantum:format=floating-point"] : []),
                "-write", `${coder}:/copy`, `${coder}:-`];

            const result = runMagickCliSync(args, files);
            expect(result.exitCode).toBe(0);
            expect(result.stderr).toBe("");
            const expected = Buffer.from(hex, "hex");
            if (floating && endian === "LSB") expected.swap16();
            const output = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : new Uint8Array();
            expect(Buffer.from(output)).toEqual(expected);
            expect(Buffer.from(files.get("/copy")!)).toEqual(expected);
        });
    }
