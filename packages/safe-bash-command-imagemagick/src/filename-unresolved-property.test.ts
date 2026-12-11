import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

for (const write of [false, true])
for (const extension of ["png", "gif"])
for (const single of [true, false])
for (const property of ["bogus", "missing", "filename:missing"])
it(`writes unresolved ${property} to ${extension} in sync, write=${write}, single=${single}`, async () => {
    const files = new Map<string, Uint8Array>();

    const output = `v%[${property}].${extension}`;
    expect(runConvertCliSync(["-size", "2x1", "-delay", "4", "xc:red", "-delay", "8", "xc:lime", "-delay", "12", "xc:blue", "in.gif"], files).exitCode).toBe(0);

    const args = [single ? "in.gif[0]" : "in.gif", ...(write ? ["-write", output, "null:"] : [output])];
    {
        const result = runConvertCliSync(args, files);
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    }

    const names = [...files.keys()];
    expect(names.sort()).toEqual(["in.gif", `v[${property}].${extension}`]);
    const bytes = files.get(`v[${property}].${extension}`)!;
    const image = decodeImage(bytes, { animated: true });
    expect([image.width, image.height]).toEqual([2, 1]);
    expect(image.pages ?? 1).toBe(1);
    const color = single ? [255, 0, 0, 255] : [0, 0, 255, 255];
    expect([...image.data]).toEqual([...color, ...color]);
});
