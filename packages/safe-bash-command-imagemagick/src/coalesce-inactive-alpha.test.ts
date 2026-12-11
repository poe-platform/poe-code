import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast/portable";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI RGBA8 results.

for (const operators of [["-coalesce"], ["-layers", "Coalesce"], []])
for (const inactive of [false, true])
for (const format of ["rgba", "PNG32"])
it(`sync ${format}: ${operators.join(" ") || "no coalesce"}, alpha ${inactive ? "Off" : "active"}`, async () => {

    const files = new Map<string, Uint8Array>();
    const argv = ["-respect-parentheses", "(", "xc:#ff000080", ")",
        "(", "xc:#0000ff80", ...(inactive ? ["-alpha", "Off"] : []), ")",
        ...operators, "-delete", "0", "-depth", "8", `${format}:/out`];

    const result = runMagickCliSync(argv, files);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    const output = files.get("/out")!;
    expect(Buffer.from(format === "rgba" ? output : decodeImage(output).data).toString("hex")).toBe(inactive ? "0000ffff" : operators.length ? "5500aac0" : "0000ff80");
});
