import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { decodeImage, encodeImage } from "@poe-code/image-ast/portable";
import { expect, it, onTestFinished } from "vitest";
import { runMagickCli, runMagickCliSync } from "./index.js";

const input = encodeImage({
  width: 17, height: 11,
  data: Uint8Array.from({ length: 17 * 11 * 4 }, (_, index) => index * 37 % 256),
  format: "png", space: "srgb", channels: 4, depth: "uchar", density: 72, hasAlpha: true
}, { format: "png", pngColorType: 6 }).data;
const sentinel = new TextEncoder().encode("SAVED");

for (const retained of [false, true]) {
  for (const format of ["jp2", "j2k", "j2c", "jpc", "jpm", "jpt"]) {
    for (const output of [`out.${format}`, `out.${format.toUpperCase()}`, `${format}:out`, `${format.toUpperCase()}:out.png`]) {
      for (const existing of [false, true]) {
        it(`refuses ${output}, existing=${existing}, retained=${retained}`, async () => {
          const destination = output.includes(":") ? output.slice(output.indexOf(":") + 1) : output;
          const files = new Map([["in.png", input]]);
          if (existing) files.set(destination, sentinel);
          const before = new Map(files);
          const filesystem = retained ? createMemoryFuseFileSystem() : undefined;
          if (filesystem) {
            onTestFinished(() => filesystem.destroy());
            for (const [path, bytes] of files) await writeFuseFile(filesystem, `/${path}`, bytes);
          }
          const args = ["in.png", output];
          const result = filesystem ? await runMagickCli(args, { filesystem, cwd: "/" }) : runMagickCliSync(args, files);
          expect(result.exitCode).toBe(1);
          expect(result.stdout).toBe("");
          expect(result.stdoutBytes?.length ?? 0).toBe(0);
          expect(result.stderr).toContain(`no encode delegate for this image format '${format.toUpperCase()}'`);
          if (filesystem) {
            const names = (await readFuseDirectory(filesystem, "/")).map(entry => new TextDecoder().decode(entry.name));
            expect(names.sort()).toEqual([...before.keys()].sort());
            for (const [path, bytes] of before) expect(await readFuseFile(filesystem, `/${path}`)).toEqual(bytes);
          } else expect(files).toEqual(before);
        });
      }
    }
  }

  for (const args of [["in.png", "jpt:-"], ["in.png", "-write", "jpt:out", "null:"], ["in.png", "jp2:-"], ["in.png", "-write", "j2k:out", "null:"]]) {
    it(`refuses ${args.join(" ")}, retained=${retained}`, async () => {
      const files = new Map([["in.png", input], ["out", sentinel]]);
      const filesystem = createMemoryFuseFileSystem();
      onTestFinished(() => filesystem.destroy());
      for (const [path, bytes] of files) await writeFuseFile(filesystem, `/${path}`, bytes);
      const result = await runMagickCli(args, retained ? { filesystem, cwd: "/" } : files);
      expect(result.exitCode).toBe(1);
      expect(result.stdout).toBe("");
      expect(result.stdoutBytes?.length ?? 0).toBe(0);
      expect(result.stderr).toContain("no encode delegate");
      expect(files).toEqual(new Map([["in.png", input], ["out", sentinel]]));
      expect(await readFuseFile(filesystem, "/out")).toEqual(sentinel);
      expect((await readFuseDirectory(filesystem, "/")).map(entry => new TextDecoder().decode(entry.name)).sort()).toEqual(["in.png", "out"]);
    });
  }

  for (const output of ["out.png", "png:out.jp2", "png:out.jpt"]) {
    it(`still writes PNG for ${output}, retained=${retained}`, async () => {
      const files = new Map([["in.png", input]]);
      const filesystem = createMemoryFuseFileSystem();
      onTestFinished(() => filesystem.destroy());
      await writeFuseFile(filesystem, "/in.png", input);
      const result = await runMagickCli(["in.png", output], retained ? { filesystem, cwd: "/" } : files);
      expect(result).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
      const path = output.includes(":") ? output.slice(output.indexOf(":") + 1) : output;
      const bytes = retained ? await readFuseFile(filesystem, `/${path}`) : files.get(path)!;
      expect([...bytes.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
      expect(decodeImage(bytes)).toMatchObject({ format: "png", width: 17, height: 11 });
    });
  }
}
