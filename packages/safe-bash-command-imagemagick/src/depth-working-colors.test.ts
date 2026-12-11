import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI command-boundary results.
const input = Buffer.from("d03090802070b0ff603020ff20a040ff1020c080603020ffd0309080a0101080", "hex");

    for (const space of ["Lab", "XYZ"] as const) {
        it.each([
            { depth: undefined, channel: undefined, copies: 1 },
            { depth: 8, channel: undefined, copies: 1 },
            { depth: 16, channel: undefined, copies: 1 },
            { depth: 8, channel: "A", copies: 1 },
            { depth: 8, channel: "RGB", copies: 1 },
            { depth: 8, channel: undefined, copies: 65 },
        ])(`sync: converts ${space} back to sRGB after depth $depth, channel $channel, copies $copies`, async ({ depth, channel, copies }) => {

            const files = new Map([["/in.raw", new Uint8Array(Buffer.concat(Array.from({ length: copies }, () => input)))], ["/out", new TextEncoder().encode("KEEP")]]);

            const args = [
                ...(space === "Lab" ? ["-size", `${copies}x1`, "xc:#2170b180"] : ["-size", `4x${2 * copies}`, "-depth", "8", "rgba:/in.raw"]),
                "-colorspace", space, ...(channel ? ["-channel", channel] : []), ...(depth === undefined ? [] : ["-depth", String(depth)]),
                "+channel", "-colorspace", "sRGB", "-depth", "8", "rgba:/out"
            ];

            const result = runConvertCliSync(args, files);
            expect({ ...result }).toEqual({ exitCode: 0, stdout: "", stderr: "" });
            const output = files.get("/out")!;
            const quantized = depth === 8 && channel !== "A";
            const expected = space === "Lab" ? quantized ? "2270b280" : "2170b180"
                : quantized ? "d03190801f70b0ff622f20ff20a03fff0624c080622f20ffd0319080a10a0f80" : input.toString("hex");
            expect(Buffer.from(output).toString("hex")).toBe(expected.repeat(copies));
        });
    }
