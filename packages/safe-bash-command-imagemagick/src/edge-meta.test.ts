import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

for (const depth of [8, 16])
it.each([
    [[], "00ffff"],
    [["-channel", "Meta0"], "00ffff"],
    [["-channel", "Default"], "00ffff"],
    [["-channel", "R"], "2080c0"],
    [["-alpha", "off"], "0060c0"],
    [["-channel", "A", "-evaluate", "set", "0", "+channel"], "000000"],
    [null, "2080c0"],
] as const)(`edge filters selected extra channels: %j (sync, depth=${depth})`, async (selection, expected) => {

    const files = new Map<string, Uint8Array>();
    const argv = ["-size", "3x1", "xc:#404040", "-duplicate", "3", "(", "+size", "xc:#202020", "xc:#808080", "xc:#c0c0c0", "+append", ")", "-combine",
        ...(selection === null ? [] : [...selection, "-edge", "1"]),
        "+channel", "-channel", "Meta0", "-separate", "+channel", "-depth", String(depth), "gray:/out"];

    const result = runMagickCliSync(argv, files);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    const output = files.get("/out")!;
    // Native ImageMagick 7.1.2-35 Q16-HDRI, selected extra channels and unselected-channel preservation.
    expect(Buffer.from(output).toString("hex")).toBe(depth === 8 ? expected : [expected.slice(0, 2), expected.slice(2, 4), expected.slice(4, 6)].map(byte => byte + byte).join(""));
});
