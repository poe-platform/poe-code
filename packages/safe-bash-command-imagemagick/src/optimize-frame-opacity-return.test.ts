import { decodeImage } from "@poe-code/image-ast/portable";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";

import { runConvertCli, runMagickCli } from "./index.js";

// ImageMagick 7.1.2-35 and 7.1.2-38 Q16-HDRI agree on these frame rectangles.
const header = Buffer.from("P7\nWIDTH 4\nHEIGHT 3\nDEPTH 4\nMAXVAL 255\nTUPLTYPE RGB_ALPHA\nENDHDR\n");
const opaque = Buffer.from("000000ff2f0d61ff5e1ac2ff8d2723ff13471dff42547eff7161dfffa06e40ff268e3aff559b9bff84a8fcffb3b55dff", "hex");
const binary = Buffer.from("000000002f0d61ff5e1ac2008d2723ff13471d0042547eff7161df00a06e40ff268e3a00559b9bff84a8fc00b3b55dff", "hex");

for (const mode of ["buffered", "retained"]) {
  it.each(["Background", "Previous"])(`${mode} trims the unchanged column when opacity returns after %s disposal`, async disposal => {
    const files = new Map<string, Uint8Array>([
      ["/opaque.pam", Buffer.concat([header, opaque])],
      ["/binary.pam", Buffer.concat([header, binary])],
    ]);
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    const args = ["-delay", "9", "-dispose", disposal, "/opaque.pam", "/binary.pam", "/opaque.pam",
      "-layers", "OptimizeFrame", "-format", "%wx%h%O:%D:%T;", "-write", "info:/out.meta", "/out.gif"];
    if (mode === "retained") for (const [path, data] of files) await writeFuseFile(filesystem, path, data);
    const result = mode === "retained" ? await runMagickCli(args, { filesystem, cwd: "/" }) : await runConvertCli(args, files);
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    const metadata = mode === "retained" ? await readFuseFile(filesystem, "/out.meta") : files.get("/out.meta")!;
    expect(new TextDecoder().decode(metadata)).toBe("4x3+0+0:Previous:9;3x3+1+0:None:9;3x3+0+0:None:9;");
    const gif = mode === "retained" ? await readFuseFile(filesystem, "/out.gif") : files.get("/out.gif")!;
    for (const page of [0, 1, 2]) {
      expect(decodeImage(gif, { page, coalesce: false })).toMatchObject({
        width: page === 0 ? 4 : 3, height: 3, disposal: page === 0 ? 3 : 1,
        virtualCanvas: { width: 4, height: 3, x: page === 1 ? 1 : 0, y: 0 },
      });
    }
    const decoded = decodeImage(gif, { animated: true });
    expect(decoded.delay).toEqual([90, 90, 90]);
    const pixels = Buffer.concat([opaque, binary, opaque]);
    for (let i = 0; i < pixels.length; i += 4) {
      expect(decoded.data[i + 3]).toBe(pixels[i + 3]);
      if (pixels[i + 3]) expect(decoded.data.subarray(i, i + 3)).toEqual(new Uint8Array(pixels.subarray(i, i + 3)));
    }
  });
}
