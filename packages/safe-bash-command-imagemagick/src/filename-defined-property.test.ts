import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

for (const write of [false, true])
for (const { options, property, filename } of [
    { options: ["-set", "label", "sample"], property: "label", filename: "xsample.png" },
    { options: ["-set", "tag", "sample"], property: "tag", filename: "xsample.png" },
    { options: ["-set", "option:tag", "sample"], property: "tag", filename: "xsample.png" },
    { options: ["-set", "filename:tag", "sample"], property: "filename:tag", filename: "xsample.png" },
    { options: ["-set", "option:tag", "sample"], property: "option:tag", filename: "x[option:tag].png" },
    { options: ["-scene", "7"], property: "scene", filename: "x7.png" },
    { options: [], property: "scene", filename: "x[scene].png" },
    { options: ["-scene", "7", "+scene"], property: "scene", filename: "x[scene].png" },
    { options: ["-scene", "%n"], property: "scene", filename: "x2.png" },
])
it(`resolves output ${property} with ${options.join(" ")} in sync, write=${write}`, async () => {
    const files = new Map<string, Uint8Array>();

    const output = `x%[${property}].png`;
    const args = ["xc:red", "xc:blue", ...options, "+adjoin", ...(write ? ["-write", output, "null:"] : [output])];
    {
        const result = runConvertCliSync(args, files);
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    }

    const names = [...files.keys()];
    expect(names).toEqual([filename]);
    const bytes = files.get(filename)!;
    const image = decodeImage(bytes, { animated: true });
    expect([image.width, image.height, image.pages ?? 1]).toEqual([1, 1, 1]);
    expect([...image.data]).toEqual([0, 0, 255, 255]);
});
