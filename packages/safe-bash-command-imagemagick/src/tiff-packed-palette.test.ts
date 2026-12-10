import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import {decodeImage} from "@poe-code/image-ast/portable";

import {runMagickCli, runMagickCliSync} from "./index.js";
import fixture from "./tiff-packed-palette-fixture.json" with {type: "json"};

// Pillow's real one-bit palette TIFF has three IFDs with out-of-order PageNumber tags.
for (const mode of ["sync", "buffered", "retained"] as const) {
  it(`identifies and converts every packed palette page and explicit first-page selection (${mode})`, async () => {
    const input = Uint8Array.from(Buffer.from(fixture.input, "base64"));
    const files = new Map([["/in.tiff", input]]);
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/in.tiff", input);
    const run = (args: string[]) => mode === "sync" ? runMagickCliSync(args, files) : runMagickCli(args, mode === "retained" ? {filesystem:filesystem, cwd: "/"} : files);
    expect(await run(["identify", "-format", "%s:%wx%h\\n", "/in.tiff"])).toMatchObject({exitCode: 0, stdout: "0:10x10\n1:20x20\n2:10x10\n", stderr: ""});
    expect(await run(["/in.tiff", "/out-%d.png"])).toMatchObject({exitCode: 0, stderr: ""});
    expect(await run(["/in.tiff[0]", "/first.png"])).toMatchObject({exitCode: 0, stderr: ""});
    for (const [page, pixel] of [[0, 128, 0, 255], [0, 0, 255, 255], [255, 0, 0, 255], [0, 128, 0, 255]].entries()) {
      const path = page === 3 ? "/first.png" : `/out-${page}.png`;
      const image = decodeImage(mode === "retained" ? await readFuseFile(filesystem, path) : files.get(path)!);
      const size = page === 1 ? 20 : 10;
      expect(image).toMatchObject({width: size, height: size});
      expect(Array.from(image.data)).toEqual(Array.from({length: size * size}, () => pixel).flat());
    }
    expect(input).toEqual(Uint8Array.from(Buffer.from(fixture.input, "base64")));
  });
}
