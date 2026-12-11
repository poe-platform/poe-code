import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

for (const write of [false, true])
for (const extension of ["png", "gif"])
for (const [value, names] of [
    ["%s", ["frame0.png", "frame1.png", "frame2.png"]],
    ["%s-%w-%h", ["frame0-2-1.png", "frame1-2-1.png", "frame2-2-1.png"]],
    ["still", ["framestill.png"]],
    ["%%s", ["frame%s.png"]],
    ["%s-%%d", ["frame0-%d.png", "frame1-%d.png", "frame2-%d.png"]],
] as const)
it(`evaluates filename property ${value} per frame in sync, write=${write}, ${extension}`, async () => {
    const files = new Map<string, Uint8Array>();

    expect(runConvertCliSync(["-size", "2x1", "-delay", "4", "xc:red", "-delay", "8", "xc:lime", "-delay", "12", "xc:blue", "in.gif"], files).exitCode).toBe(0);

    const output = `frame%[filename:key].${extension}`;
    const expectedNames = names.map(name => name.replace(".png", `.${extension}`));
    const args = ["in.gif", "-set", "filename:key", value, ...(write ? ["-write", output, "null:"] : [output])];
    {
        expect(runConvertCliSync(args, files)).toMatchObject({ exitCode: 0, stderr: "" });
    }

    expect(([...files.keys()]).sort()).toEqual(["in.gif", ...expectedNames].sort());
    for (const [index, name] of expectedNames.entries()) {
        const image = decodeImage(files.get(name)!);
        expect([image.width, image.height]).toEqual([2, 1]);
        const color = names.length === 1 ? [0, 0, 255, 255] : [[255, 0, 0, 255], [0, 255, 0, 255], [0, 0, 255, 255]][index]!;
        expect([...image.data]).toEqual([...color, ...color]);
    }
});
