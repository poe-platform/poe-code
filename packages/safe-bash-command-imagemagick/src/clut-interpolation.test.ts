import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: source Integer changes the lookup extent;
// table Integer only changes how that extent is sampled.

for (const beforeRead of [false, true])
for (const [source, table, global, expected] of [
    ["", "Nearest", "", "ff00000000ff0000ff"],
    ["Nearest", "", "", "ff00000000ff0000ff"],
    ["", "", "Nearest", "ff00000000ff0000ff"],
    ["", "Bilinear", "", "ff00007f00800000ff"],
    ["Bilinear", "", "", "ff00007f00800000ff"],
    ["", "", "Bilinear", "ff00007f00800000ff"],
    ["Integer", "", "", "ff00000000ff0000ff"],
    ["", "Integer", "", "ff0000ff00000000ff"],
    ["Bilinear", "Integer", "", "ff00007f00800000ff"],
    ["Integer", "Bilinear", "", "ff00000000ff0000ff"],
    ["Nearest", "Integer", "Bilinear", "ff00007f00800000ff"],
    ["Nearest", "Integer", "+interpolate", "ff00007f00800000ff"]
])
it(`sync, beforeRead=${beforeRead}: CLUT interpolation source=${source}, table=${table}, global=${global}`, async () => {
    const files = new Map<string, Uint8Array>();

    const sourceSetting = source ? ["-interpolate", source] : [], tableSetting = table ? ["-interpolate", table] : [];
    const args = ["-respect-parentheses", "(", ...(beforeRead ? sourceSetting : []), "xc:black", "xc:#808080", "xc:white", "+append",
        ...(!beforeRead ? sourceSetting : []), ")", "(", ...(beforeRead ? tableSetting : []), "xc:red", "xc:blue", "+append",
        ...(!beforeRead ? tableSetting : []), ")", ...(global === "+interpolate" ? [global] : global ? ["-interpolate", global] : []),
        "-clut", "-depth", "8", "rgb:/out"];

    const result = runConvertCliSync(args, files);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    const output = files.get("/out")!;
    expect(Buffer.from(output).toString("hex")).toBe(expected);
});
