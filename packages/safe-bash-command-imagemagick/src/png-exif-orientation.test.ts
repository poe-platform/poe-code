import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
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
// Each EXIF control runs once; the original/repaired cases retain both
// orientation flags, with command, async and sync entry points represented.
for (const [mode, control, auto] of [
  ["command", "original", false],
  ["async", "original", true],
  ["sync", "repaired", false],
  ["command", "repaired", true],
  ["async", "no-exif", false],
  ["command", "strip", true],
  ["sync", "exclude-exif", false],
  ["command", "exclude-orientation", true],
  ["async", "exclude-all", false],
] as const) {
  it(`preserves PNG orientation with GPS EXIF (${mode}/${control}, auto=${auto})`, async () => {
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
    expect([decoded.width, decoded.height]).toEqual([800, 531]);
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
  });
}
