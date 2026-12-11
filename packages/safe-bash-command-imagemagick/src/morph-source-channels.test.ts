import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// First four cases use ImageMagick 7.1.2-35 Q16-HDRI reference pixels.
// Also cover default/reset masks, overrides, successive pairs and extra channels.
const cases = [
    { name: "different grouped channels", inputs: ["(", "xc:#20406080", "-channel", "R", ")", "(", "xc:#a0c0e040", "-channel", "G", ")"], expected: "60c0e040" },
    { name: "restored outer channels", inputs: ["-respect-parentheses", "(", "xc:#20406080", "-channel", "R", ")", "(", "xc:#a0c0e040", "-channel", "G", ")"], expected: "60c0e040" },
    { name: "shared red channel", inputs: ["xc:#20406080", "xc:#a0c0e040", "-channel", "R"], expected: "60c0e040" },
    { name: "default channels", inputs: ["xc:#20406080", "xc:#a0c0e040"], expected: "6080a060" },
    { name: "default first source", inputs: ["xc:#20406080", "(", "xc:#a0c0e040", "-channel", "G", ")"], expected: "6080a060" },
    { name: "reset source channels", inputs: ["(", "xc:#20406080", "-channel", "R", "+channel", ")", "(", "xc:#a0c0e040", "-channel", "G", ")"], expected: "6080a060" },
    { name: "shared override", inputs: ["(", "xc:#20406080", "-channel", "R", ")", "(", "xc:#a0c0e040", "-channel", "G", ")", "-channel", "A"], expected: "a0c0e060" },
    { name: "successive pair masks", inputs: ["(", "xc:#20406080", "-channel", "R", ")", "(", "xc:#a0c0e040", "-channel", "G", ")", "(", "xc:#e0206080", "-channel", "B", ")"], remove: "0,2,4", expected: "60c0e040e0706080" },
    { name: "extra source channel", inputs: ["(", "xc:black", "-duplicate", "3", "xc:#404040", "-combine", "-channel", "Meta0", ")", "(", "xc:black", "-duplicate", "3", "xc:#808080", "-combine", "-channel", "R", ")"], after: ["-channel", "Meta0", "-separate"], expected: "606060ff" },
];

it.each(cases)(`sync: morph uses source channels with $name`, async ({ inputs, expected, remove = "0,2", after = [] }) => {
    const argv = [...inputs, "-morph", "1", "-delete", remove, ...after, "+channel", "-depth", "8", "rgba:-"];

    const files = new Map<string, Uint8Array>();

    const result = runMagickCliSync(argv, files);
    expect(result.stderr).toBe("");
    expect(result.exitCode).toBe(0);
    const bytes = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : new Uint8Array();
    expect(Buffer.from(bytes).toString("hex")).toBe(expected);
});
