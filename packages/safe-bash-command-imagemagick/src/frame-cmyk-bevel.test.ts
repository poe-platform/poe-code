import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI, including the composited center pixel.

    for (const channel of ["", "K", "Default"]) {
        it.each([
            { geometry: "1x1+1+0", black: "5050507d2b00000000", cmyka: "e674a050ff", rgba: "115f41ff" },
            { geometry: "1x1+0+1", black: "000000002b7d505050", cmyka: "5e173200ff", rgba: "a1e8cdff" },
            { geometry: "1x1", black: "000000002b00000000", cmyka: "da357500ff", rgba: "25ca8aff" },
        ])(`sync: CMYK frame $geometry shades black ink (${channel || "implicit channels"})`, async ({ geometry, black, cmyka, rgba }) => {
            for (const output of ["gray", "cmyka", "rgba"]) {
                const argv = ["xc:#345caa80", "-colorspace", "CMYK", "-mattecolor", "#da3575",
                    ...(channel ? ["-channel", channel] : []), "-frame", geometry,
                    ...(output === "gray" ? ["-channel", "K", "-separate"] : output === "rgba" ? ["-colorspace", "sRGB"] : []),
                    "-depth", "8", `${output}:/out`];

                const files = new Map<string, Uint8Array>();

                const result = runMagickCliSync(argv, files);
                expect({ exitCode: result.exitCode, stderr: result.stderr }).toEqual({ exitCode: 0, stderr: "" });
                const bytes = Buffer.from(files.get("/out")!);
                if (output === "gray") expect(bytes.toString("hex")).toBe(black);
                else {
                    const channels = output === "cmyka" ? 5 : 4;
                    expect(bytes).toHaveLength(9 * channels);
                    expect(bytes.subarray(0, channels).toString("hex")).toBe(output === "cmyka" ? cmyka : rgba);
                    expect(bytes.subarray(4 * channels, 5 * channels).toString("hex")).toBe(output === "cmyka" ? "c8aa6f2bff" : "2e4778ff");
                }
            }
        });
    }
