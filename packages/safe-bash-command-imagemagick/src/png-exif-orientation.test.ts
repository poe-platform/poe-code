import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { onTestFinished, expect, it } from "vitest";

import { decodeImage } from "@poe-code/image-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { createMagickCommand, runConvertCli, runConvertCliSync } from "./index.js";

// Pillow Tests/images/exif_gps_typeerror.jpg at 9990410f002fe8e8667511e53f7454d71cb8fbda.
// SHA256: 2ed5855e452e9798fc21c02e81213c84d0b4d52f2870212b179cdd1371a101a3.
const original = readFileSync(new URL("./fixtures/exif-gps-typeerror.jpg", import.meta.url));
const repaired = Buffer.from(original);
repaired.writeUInt16BE(0xffff, 94);
const magick = process.env.IMAGEMAGICK_TEST_BINARY ?? "magick";

for (const mode of ["command", "async", "sync"] as const) {
  for (const control of ["original", "repaired", "no-exif", "strip", "exclude-exif", "exclude-orientation", "exclude-all"] as const) {
    it.each([false, true])(`preserves native PNG orientation with GPS EXIF (${mode}/${control}, auto=%s)`, async auto => {
      const input = control === "repaired" ? repaired : original;
      const excluded = control === "exclude-exif" ? "eXIf" : control === "exclude-orientation" ? "orNT" : control === "exclude-all" ? "all" : undefined;
      const options = [...(control === "no-exif" ? ["+profile", "exif"] : control === "strip" ? ["-strip"] : []),
        ...(excluded ? ["-define", `png:exclude-chunk=${excluded}`] : []), ...(auto ? ["-auto-orient"] : ["-orient", "RightTop"])];
      const args = ["/input.jpg", ...options, "/output.png"];
      const files = new Map<string, Uint8Array>([["/input.jpg", input]]), fs = createMemoryFuseFileSystem();
      onTestFinished(() => fs.destroy());
      await writeFuseFile(fs, "/input.jpg", input);
      const result = mode === "command" ? await createMagickCommand().execute({ command: "magick",
        args: createCommandArguments(args).args, cwd: "/", env: {}, fs:fs,
        stdin: (async function* () {})(), signal: new AbortController().signal,
        stdout: { write: async () => {} }, stderr: { write: async () => {} } })
        : mode === "sync" ? runConvertCliSync(args, files) : await runConvertCli(args, files);
      expect(result).toMatchObject({ exitCode: 0 });
      const output = mode === "command" ? await readFuseFile(fs, "/output.png") : files.get("/output.png")!;
      const chunks = new Map<string, Buffer>(), buffer = Buffer.from(output);
      for (let offset = 8; offset < buffer.length; offset += buffer.readUInt32BE(offset) + 12) {
        chunks.set(buffer.toString("ascii", offset + 4, offset + 8), buffer.subarray(offset + 8, offset + 8 + buffer.readUInt32BE(offset)));
      }
      const hasOrientation = excluded !== "orNT" && excluded !== "all";
      const hasExif = !["no-exif", "strip", "exclude-exif", "exclude-all"].includes(control);
      expect(chunks.get("orNT")).toEqual(hasOrientation ? Buffer.from([auto ? 1 : 6]) : undefined);
      expect(chunks.has("eXIf")).toBe(hasExif);
      const decoded = decodeImage(output), source = decodeImage(input);
      expect(Buffer.from(decoded.data).equals(source.data)).toBe(true);
      if (control === "strip" || excluded === "all") expect(decoded.xmp).toBeUndefined();
      else expect(Buffer.from(decoded.xmp!).equals(source.xmp!)).toBe(true);
      if (hasExif) {
        // IFD0 is relocated and density rationals at 98..114 are normalized.
        // Preserve all other original entries, GPS bytes, text and thumbnail data.
        for (const [start, end] of [[8, 98], [114, source.exif!.length]] as const) {
          expect(Buffer.from(decoded.exif!.subarray(start, end)).equals(source.exif!.subarray(start, end))).toBe(true);
        }
      }
      if (!hasOrientation) return;
      const identified = spawnSync(magick, ["identify", "-format", "%[orientation]", "png:-"], { input: output, encoding: "utf8" });
      expect(identified.status, identified.stderr).toBe(0);
      expect(identified.stdout).toBe(auto ? "TopLeft" : "RightTop");
      const rotated = spawnSync(magick, ["png:-", "-auto-orient", "-depth", "8", "rgba:-"], { input: output, maxBuffer: 4 * 1024 * 1024 });
      const expected = spawnSync(magick, ["jpeg:-", ...options, "-auto-orient", "-depth", "8", "rgba:-"], { input, maxBuffer: 4 * 1024 * 1024 });
      expect(rotated.status, rotated.stderr.toString()).toBe(0);
      expect(expected.status, expected.stderr.toString()).toBe(0);
      expect(rotated.stdout.equals(expected.stdout)).toBe(true);
      const dimensions = spawnSync(magick, ["png:-", "-auto-orient", "-format", "%wx%h", "info:"], { input: output, encoding: "utf8" });
      expect(dimensions.stdout).toBe(auto ? "800x531" : "531x800");
    });
  }
}
