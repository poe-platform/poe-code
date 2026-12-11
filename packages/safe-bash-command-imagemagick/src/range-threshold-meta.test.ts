import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI reference bytes.
const input = ["xc:#505050", "-duplicate", "3", "xc:#808080"];
const cases = [
    { name: "selected Meta0", channels: ["-channel", "Meta0"], expected: "ff" },
    { name: "default synchronizes Meta0", channels: [], expected: "b6" },
    { name: "explicit Default synchronizes Meta0", channels: ["-channel", "Default"], expected: "b6" },
    { name: "Meta0 preserves red", channels: ["-channel", "Meta0"], output: "R", expected: "50" },
    { name: "red preserves Meta0", channels: ["-channel", "R"], expected: "80" },
    { name: "default synchronizes red", channels: [], output: "R", expected: "b6" },
    { name: "Meta1 preserves Meta0", channels: ["-channel", "Meta1"], extra: ["xc:#808080"], expected: "80" },
    { name: "selected Meta1", channels: ["-channel", "Meta1"], extra: ["xc:#808080"], output: "Meta1", expected: "ff" },
];

    for (const threshold of ["10,40,60,90%", "6553.5,26214,39321,58981.5", "%[fx:10],40,60,90%"] as const)
    it.each(cases)(`sync ${threshold}: range-threshold $name`, async ({ channels, expected, extra = [], output = "Meta0" }) => {
        const files = new Map<string, Uint8Array>();

        const argv = [...input, ...extra, ...(output ? ["-combine"] : []), ...channels, "-range-threshold", threshold, "+channel",
            ...(output ? ["-channel", output, "-separate", "+channel"] : []), "-depth", "8", "-endian", "MSB", "gray:out"];

        const result = runMagickCliSync(argv, files);
        expect({ ...result }).toEqual({ exitCode: 0, stdout: "", stderr: "" });
        const bytes = files.get("out")!;
        expect(Buffer.from(bytes).toString("hex")).toBe(expected);
    });
