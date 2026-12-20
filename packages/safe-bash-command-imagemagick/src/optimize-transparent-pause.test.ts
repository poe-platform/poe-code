import { decodeImage } from "@poe-code/image-ast/portable";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";

import { runConvertCli, runMagickCli } from "./index.js";

// ImageMagick 7.1.2-35 and 7.1.2-38 Q16-HDRI agree on the stack and GIF controls.
const header = Buffer.from("P7\nWIDTH 4\nHEIGHT 3\nDEPTH 4\nMAXVAL 255\nTUPLTYPE RGB_ALPHA\nENDHDR\n");
const binary = Buffer.from("000000002f0d61ff5e1ac2008d2723ff13471d0042547eff7161df00a06e40ff268e3a00559b9bff84a8fc00b3b55dff", "hex");
const opaque = Buffer.from("000000ff2f0d61ff5e1ac2ff8d2723ff13471dff42547eff7161dfffa06e40ff268e3aff559b9bff84a8fcffb3b55dff", "hex");
const clear = Buffer.from("000000002f0d61005e1ac2008d27230013471d0042547e007161df00a06e4000268e3a00559b9b0084a8fc00b3b55d00", "hex");

for (const mode of ["buffered", "retained"]) {
  for (const method of ["Optimize", "OptimizeFrame", "OptimizePlus"]) {
    it.each(["Background", "Previous"])(`${mode} ${method} keeps a one-pixel pause after %s clears the final display`, async disposal => {
      const files = new Map<string, Uint8Array>([
        ["/binary.pam", Buffer.concat([header, binary])],
        ["/opaque.pam", Buffer.concat([header, opaque])],
        ["/clear.pam", Buffer.concat([header, clear])],
      ]);
      const filesystem = createMemoryFuseFileSystem();
      onTestFinished(() => filesystem.destroy());
      const args = ["-delay", "9", "-dispose", disposal, "/binary.pam", "/opaque.pam", "/clear.pam",
        "-layers", method, "-format", "%wx%h%O:%D:%T;", "-write", "info:/out.meta", "/out.gif"];
      if (mode === "retained") for (const [path, data] of files) await writeFuseFile(filesystem, path, data);
      const result = mode === "retained" ? await runMagickCli(args, { filesystem, cwd: "/" }) : await runConvertCli(args, files);
      expect(result).toMatchObject({ exitCode: 0, stderr: "" });
      const metadata = mode === "retained" ? await readFuseFile(filesystem, "/out.meta") : files.get("/out.meta")!;
      expect(new TextDecoder().decode(metadata)).toBe("3x3+1+0:None:9;4x3+0+0:Background:9;1x1-1-1:Background:9;");
      const gif = mode === "retained" ? await readFuseFile(filesystem, "/out.gif") : files.get("/out.gif")!;
      for (const [page, width, height, x, disposal] of [[0, 3, 3, 1, 1], [1, 4, 3, 0, 2], [2, 1, 1, 0, 2]] as const) {
        expect(decodeImage(gif, { page, coalesce: false })).toMatchObject({
          width, height, disposal, virtualCanvas: { width: 4, height: 3, x, y: 0 },
        });
      }
      const decoded = decodeImage(gif, { animated: true });
      expect(decoded.delay).toEqual([90, 90, 90]);
      const pixels = Buffer.concat([binary, opaque, clear]);
      expect(decoded.data.length).toBe(pixels.length);
      for (let i = 0; i < pixels.length; i += 4) {
        expect(decoded.data[i + 3]).toBe(pixels[i + 3]);
        if (pixels[i + 3]) expect(decoded.data.subarray(i, i + 3)).toEqual(new Uint8Array(pixels.subarray(i, i + 3)));
      }
    });
  }
}
