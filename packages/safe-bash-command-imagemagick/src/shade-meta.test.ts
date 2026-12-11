import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

for (const uniform of [true, false])
for (const channel of ["", "Default", "Meta0", "Meta1", "R"])
for (const separated of ["Meta0", "Meta1"])
it(`writes shade to ${separated}, selecting ${channel || "implicit default"}, uniform=${uniform}, sync`, async () => {
    const files = new Map<string, Uint8Array>();

    const args = ["xc:#345caa80", ...(uniform ? [] : ["xc:#cf7822ff", "xc:#3a456100", "+append"]),
        "-channel-fx", "red=>meta0,green=>meta1", ...(channel ? ["-channel", channel] : []), "-shade", "30x40",
        "-channel", separated, "-separate", "-depth", "8", "gray:out"];

    const result = runConvertCliSync(args, files);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    const output = files.get("out")!;
    // Native ImageMagick 7.1.2-35 Q16-HDRI, including untouched extra planes.
    const selected = !channel || channel === "Default" || channel === separated;
    const expected = selected ? uniform ? "a4" : "75b7d5"
        : separated === "Meta0" ? uniform ? "34" : "34cf3a" : uniform ? "5c" : "5c7845";
    expect(Buffer.from(output).toString("hex")).toBe(expected);
});
