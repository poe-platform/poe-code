import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast/portable";

import { createIdentifyCommand, createMagickCommand, runIdentifyCli, runIdentifyCliSync, runMagickCli, runMagickCliSync } from "./index.js";

// One float sample per pixel, with the same omitted tags as Pillow's 10ct_32bit_128.tiff.
function fixture(photometric?: number) {
  const tags = [[256, 4, 1, 2], [257, 4, 1, 2], [258, 3, 1, 32],
    [259, 3, 1, 1], [273, 4, 1, 8], [279, 4, 1, 16], [339, 3, 1, 3]];
  if (photometric !== undefined) tags.push([262, 3, 1, photometric]);
  const bytes = new Uint8Array(30 + tags.length * 12), view = new DataView(bytes.buffer);
  bytes.set([73, 73, 42, 0]); view.setUint32(4, 24, true);
  [0, 0.25, 0.75, 1].forEach((value, i) => view.setFloat32(8 + i * 4, value, true));
  view.setUint16(24, tags.length, true);
  tags.forEach(([tag, type, count, value], i) => {
    const at = 26 + i * 12;
    view.setUint16(at, tag!, true); view.setUint16(at + 2, type!, true);
    view.setUint32(at + 4, count!, true); view.setUint32(at + 8, value!, true);
  });
  return bytes;
}

for (const mode of ["sync", "buffered", "retained", "command"] as const) {
  for (const photometric of [undefined, 2, 1]) {
    for (const flags of [[], ["-verbose"], ["-format", "%w %h %[min] %[max] %[mean]"], ["-ping", "-verbose"], ["convert"]]) {
      it(`validates TIFF photometric=${photometric}, ${flags.join(" ") || "brief"} (${mode})`, async () => {
        const valid = photometric === 1, convert = flags[0] === "convert";
        const original = new TextEncoder().encode("keep");
        const files = new Map([["/in.tif", fixture(photometric)], ["/out.png", original]]);
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
        const args = convert ? ["/in.tif", "/out.png"] : [...flags, "/in.tif"];
        let stdout = "", stderr = "";
        const result = mode === "command" ? await (convert ? createMagickCommand() : createIdentifyCommand()).execute({
          command: convert ? "magick" : "identify", args, cwd: "/", env: {}, fs:fs,
          signal: new AbortController().signal, stdin: (async function* () {})(),
          stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
          stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
        }) : mode === "sync" ? (convert ? runMagickCliSync : runIdentifyCliSync)(args, files)
          : await (convert ? runMagickCli : runIdentifyCli)(args, mode === "retained" ? { filesystem: fs, cwd: "/" } : files);
        const output = { stdout, stderr, ...result };
        expect(output.exitCode).toBe(valid ? 0 : 1);
        if (!valid) {
          expect(output.stdout).toBe("");
          expect(output.stderr).toContain(photometric === undefined ? "Missing TIFF PhotometricInterpretation" : "Invalid TIFF SamplesPerPixel");
        } else {
          expect(output.stderr).toBe("");
          if (!convert) {
            expect(output.stdout).not.toContain("undefined");
            expect(output.stdout).not.toContain("NaN");
            expect(output.stdout).toContain(flags[0] === "-format" ? "2 2 " : "2x2");
          }
        }
        if (convert) {
          const bytes = mode === "command" || mode === "retained" ? await readFuseFile(fs, "/out.png") : files.get("/out.png")!;
          if (!valid) expect(bytes).toEqual(original);
          else expect(decodeImage(bytes).data).toEqual(Uint8Array.of(0, 0, 0, 255, 64, 64, 64, 255, 191, 191, 191, 255, 255, 255, 255, 255));
        }
      });
    }
  }
}
