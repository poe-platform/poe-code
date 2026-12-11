import { spawnSync } from "node:child_process";
import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

const magick = process.env.IMAGEMAGICK_TEST_BINARY ?? "magick";

const input = spawnSync(magick, ["-size", "2x1", "-depth", "16", "-endian", "MSB", "rgb:-", "PNG48:-"], { input: Buffer.from("1234456789abcdef13792468", "hex") }).stdout;

    for (const coder of ["rgb", "rgba", "bgr", "bgra", "gray", "graya", "ppm", "png"]) {
        for (const endian of ["MSB", "LSB", "Undefined"]) {
            it(`sync: ${coder} ${endian} matches native bytes`, async () => {
                const options = ["-depth", "16", "-endian", endian];
                const native = spawnSync(magick, ["png:-", ...options, `${coder}:-`], { input });
                expect(native.status).toBe(0);
                const files = new Map([["in.png", new Uint8Array(input)]]);

                const args = ["in.png", ...options, "-write", `${coder}:out.bin`, `${coder}:-`];
                const result = runConvertCliSync(args, files);
                expect(result.exitCode, result.stderr).toBe(0);
                const written = files.get("out.bin")!;
                for (const bytes of [written, result.stdoutBytes!]) {
                    if (coder === "png") {
                        const decoded = spawnSync(magick, ["png:-", "-depth", "16", "-endian", "MSB", "rgb:-"], { input: bytes });
                        expect(decoded.status).toBe(0);
                        expect(decoded.stdout.toString("hex")).toBe("1234456789abcdef13792468");
                    } else expect(Buffer.from(bytes)).toEqual(native.stdout);
                }
            });
        }
    }
