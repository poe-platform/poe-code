import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI keeps a cleared read-mask channel from the first frame.
const cases = [
    { name: "first-frame merge mask", input: ["(", "xc:red", "-read-mask", "xc:white", ")", "xc:blue", "-layers", "merge"], channel: "b", expected: "0" },
    { name: "single-frame mosaic mask", input: ["xc:red", "-read-mask", "xc:white", "-mosaic"], channel: "r", expected: "0" },
    { name: "removed merge mask", input: ["(", "xc:red", "-read-mask", "xc:white", ")", "xc:blue", "-layers", "merge", "+read-mask"], channel: "b", expected: "1" },
    { name: "second-frame merge mask", input: ["xc:red", "(", "xc:blue", "-read-mask", "xc:white", ")", "-layers", "merge"], channel: "b", expected: "1" },
];

    it.each(cases)(`sync: matches native $name`, async ({ input, channel, expected }) => {
        const args = [...input, "-format", `%[fx:mean.${channel}]`, "info:-"];

        const result = runMagickCliSync(args, new Map());
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        expect(result.stdout).toBe(expected);
    });
