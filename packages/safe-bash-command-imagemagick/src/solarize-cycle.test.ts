import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI; the second PNG has an unused palette entry.
const fixtures = [
    {
        name: "ordered palette",
        png: "iVBORw0KGgoAAAANSUhEUgAAAAMAAAABAgMAAABmjvwnAAAADFBMVEUgICAoWozSoG4AAACiSI3YAAAACklEQVR4nGOQAAAAGgAZLYj0NgAAAABJRU5ErkJggg==",
        cases: [
            { options: [], expected: "202020ff285a8cffd2a06eff" },
            { options: ["-cycle", "1"], expected: "285a8cffd2a06eff000000ff" },
            { options: ["-solarize", "50%"], expected: "202020ff285a73ff2d5f6eff" },
            { options: ["-solarize", "50%", "-cycle", "1"], expected: "285a73ff2d5f6eff000000ff" },
        ],
    },
    {
        name: "unused palette entry",
        png: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABAQMAAAAl21bKAAAABlBMVEUAAADIoIxw0g3VAAAACklEQVR4nGNgAAAAAgABSK+kcQAAAABJRU5ErkJggg==",
        cases: [
            { options: [], expected: "000000ff" },
            { options: ["-cycle", "1"], expected: "c8a08cff" },
            { options: ["-solarize", "50%"], expected: "000000ff" },
            { options: ["-solarize", "50%", "-cycle", "1"], expected: "375f73ff" },
        ],
    },
];

    for (const fixture of fixtures) {
        it.each(fixture.cases)(`sync: ${fixture.name} $options`, async ({ options, expected }) => {
            const input = Buffer.from(fixture.png, "base64");
            const files = new Map<string, Uint8Array>([["/in.png", input]]);

            const args = ["/in.png", ...options, "-depth", "8", "rgba:/out"];
            const stderr = "";
            const result = runConvertCliSync(args, files);
            expect(result.exitCode, typeof result.stderr === "string" ? result.stderr : stderr).toBe(0);
            const actual = files.get("/out")!;
            expect(Buffer.from(actual).toString("hex")).toBe(expected);
        });
    }
