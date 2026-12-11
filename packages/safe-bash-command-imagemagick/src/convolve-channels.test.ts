import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI, complete -depth 8 rgba:- output.
const cases = [
    { name: "identity", selection: ["-channel", "R"], rgba: "0a141e405a6e82c0" },
    { name: "alpha", selection: ["-channel", "A"], rgba: "0a141e6b5a6e8295" },
    { name: "red", selection: ["-channel", "R"], rgba: "3a141e404f6e82c0" },
    { name: "RGB", selection: ["-channel", "RGB"], rgba: "3a4a5a404f6174c0" },
    { name: "RGBA", selection: ["-channel", "RGBA"], rgba: "3a4a5a6b4f617495" },
    { name: "Default", selection: ["-channel", "Default"], rgba: "3a4a5a6b4f617495" },
    { name: "implicit default", selection: [], rgba: "3a4a5a6b4f617495" },
    { name: "reset selection", selection: ["-channel", "A", "+channel"], rgba: "3a4a5a6b4f617495" },
];

it.each(cases)(`convolves only selected channels (sync, $name)`, async ({ name, selection, rgba }) => {
    const files = new Map<string, Uint8Array>();

    const tokens = ["xc:#0a141e40", "xc:#5a6e82c0", "+append", ...selection,
        "-convolve", name === "identity" ? "0,0,0,0,1,0,0,0,0" : "0,0,0,1,1,1,0,0,0", "+channel", "-depth", "8", "rgba:/out"];

    const result = runConvertCliSync(tokens, files);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    const output = files.get("/out")!;
    expect(Buffer.from(output).toString("hex")).toBe(rgba);
});
