import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

for (const write of [false, true])
for (const extension of ["png", "gif"])
it(`overwrites a shared filename-property ${extension} path in sync, write=${write}`, async () => {
    const files = new Map<string, Uint8Array>();

    const output = `v%[filename:key].${extension}`;
    expect(runConvertCliSync(["-size", "2x1", "-delay", "4", "xc:red", "-delay", "8", "xc:lime", "-delay", "12", "xc:blue", "in.gif"], files).exitCode).toBe(0);

    const args = ["in.gif",
        "-set", "filename:key", "still", ...(write ? ["-write", output, "null:"] : [output])];
    {
        const result = runConvertCliSync(args, files);
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    }

    const names = [...files.keys()];
    expect(names.sort()).toEqual(["in.gif", `vstill.${extension}`]);
    const bytes = files.get(`vstill.${extension}`)!;
    const image = decodeImage(bytes, { animated: true });
    expect([image.width, image.height]).toEqual([2, 1]);
    expect(image.pages ?? 1).toBe(1);
    expect([...image.data]).toEqual([0, 0, 255, 255, 0, 0, 255, 255]);
});

it(`keeps ordinary animations and scene output in sync`, async () => {
    const files = new Map<string, Uint8Array>();

    const args = ["-size", "2x1", "xc:red", "xc:lime", "xc:blue", "-write", "out.gif", "frame%02d.png"];
    const result = runConvertCliSync(args, files);
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    const names = [...files.keys()];
    expect(names.sort()).toEqual(["frame00.png", "frame01.png", "frame02.png", "out.gif"]);
    for (const [index, name] of ["frame00.png", "frame01.png", "frame02.png"].entries()) {
        const bytes = files.get(name)!;
        expect([...decodeImage(bytes).data.slice(0, 4)]).toEqual([[255, 0, 0, 255], [0, 255, 0, 255], [0, 0, 255, 255]][index]);
    }
    const bytes = files.get("out.gif")!;
    expect(decodeImage(bytes, { animated: true }).pages).toBe(3);
});
