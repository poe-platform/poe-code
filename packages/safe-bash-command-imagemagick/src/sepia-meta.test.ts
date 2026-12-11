import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI. The fifth combined plane is Meta0.
const input = ["(", "xc:#202020", "xc:#606060", "+append", ")", "-duplicate", "3",
    "(", "xc:#404040", "xc:#c0c0c0", "+append", ")", "-combine"];

    it.each([
        { name: "unchanged control", args: [], format: "gray", expected: "40c0" },
        { name: "default", args: ["-sepia-tone", "80%"], format: "gray", expected: "26ff" },
        { name: "RGBA control", args: ["-sepia-tone", "80%"], format: "rgba", expected: "71000000fff01eaa" },
        { name: "Meta0", args: ["-channel", "Meta0", "-sepia-tone", "80%"], format: "gray", expected: "00ff" },
        { name: "explicit Default", args: ["-channel", "Default", "-sepia-tone", "80%"], format: "gray", expected: "26ff" },
        { name: "red control", args: ["-channel", "R", "-sepia-tone", "80%"], format: "gray", expected: "40c0" },
    ])(`sync: sepia fifth channel $name`, async ({ args, format, expected }) => {
        const files = new Map<string, Uint8Array>();

        const argv = [...input, ...args, "+channel", ...(format === "gray" ? ["-channel", "Meta0", "-separate", "+channel"] : []), "-depth", "8", `${format}:/out`];

        const result = runConvertCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        const output = files.get("/out")!;
        expect(Buffer.from(output).toString("hex")).toBe(expected);
    });
