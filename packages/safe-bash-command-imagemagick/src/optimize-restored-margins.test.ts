import { decodeImage } from "@poe-code/image-ast/portable";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";

import { runConvertCli, runMagickCli } from "./index.js";

// ImageMagick 7.1.2-35 and -38: opaque -> alternating transparent/opaque columns -> opaque.
const opaque = Buffer.from("50370a574944544820340a48454947485420330a444550544820340a4d415856414c203235350a5455504c54595045205247425f414c5048410a454e444844520a000000ff2f0d61ff5e1ac2ff8d2723ff13471dff42547eff7161dfffa06e40ff268e3aff559b9bff84a8fcffb3b55dff", "hex");
const binary = Buffer.from("50370a574944544820340a48454947485420330a444550544820340a4d415856414c203235350a5455504c54595045205247425f414c5048410a454e444844520a000000002f0d61ff5e1ac2008d2723ff13471d0042547eff7161df00a06e40ff268e3a00559b9bff84a8fc00b3b55dff", "hex");

for (const retained of [false, true]) {
  for (const disposal of ["Background", "Previous"]) {
    it.each(["stack", "gif"])(`crops the restored middle frame after ${disposal} in %s (retained=${retained})`, async output => {
      const files = new Map([["/opaque.pam", opaque], ["/binary.pam", binary]]);
      const filesystem = createMemoryFuseFileSystem();
      onTestFinished(() => filesystem.destroy());
      if (retained) for (const [path, bytes] of files) await writeFuseFile(filesystem, path, bytes);
      const args = ["-delay", "9", "-dispose", disposal, "/opaque.pam", "/binary.pam", "/opaque.pam", "-layers", "Optimize",
        ...(output === "stack" ? ["-format", "%wx%h%O:%D:%T;", "info:/out.meta"] : ["/out.gif"])];
      expect(retained ? await runMagickCli(args, { filesystem, cwd: "/" }) : await runConvertCli(args, files))
        .toMatchObject({ exitCode: 0, stderr: "" });
      const path = output === "stack" ? "/out.meta" : "/out.gif";
      const bytes = retained ? await readFuseFile(filesystem, path) : files.get(path)!;
      if (output === "stack") {
        expect(new TextDecoder().decode(bytes)).toBe("4x3+0+0:Previous:9;3x3+1+0:None:9;3x3+0+0:None:9;");
      } else {
        for (let page = 0; page < 3; page++) {
          expect(decodeImage(bytes, { page, coalesce: false })).toMatchObject({
            width: page === 0 ? 4 : 3, height: 3,
            virtualCanvas: { width: 4, height: 3, x: page === 1 ? 1 : 0, y: 0 },
            disposal: page === 0 ? 3 : 1,
          });
        }
        const playback = decodeImage(bytes, { animated: true });
        expect(playback.delay).toEqual([90, 90, 90]);
        const pixels = Buffer.concat([opaque.subarray(-48), binary.subarray(-48), opaque.subarray(-48)]);
        for (let i = 0; i < pixels.length; i += 4) {
          expect(playback.data[i + 3]).toBe(pixels[i + 3]);
          if (pixels[i + 3]) expect(playback.data.subarray(i, i + 3)).toEqual(new Uint8Array(pixels.subarray(i, i + 3)));
        }
      }
    });
  }
}
