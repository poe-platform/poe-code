import assert from "node:assert/strict";
import { describe, expect, it } from "vitest";
import { PdfDocument, cosArray, cosNumber, dictSet, decodePng } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftocairoCommand, createPdftoppmCommand, runPdftocairoCli, runPdftoppmCli } from "./index.js";

for (const [name, run, command] of [
  ["pdftoppm", runPdftoppmCli, createPdftoppmCommand()],
  ["pdftocairo", runPdftocairoCli, createPdftocairoCommand()],
] as const) {
  describe(name, () => {
    for (const unit of [undefined, 1, 2, 0.5]) for (const rotation of [0, 90] as const) for (const crop of [false, true]) {
      const width = crop ? 100 : 120, height = crop ? 60 : 80;
      // Cairo's axis targets describe the rotated output; Splash's describe PDF axes.
      const w = name === "pdftocairo" && rotation ? height : width;
      const h = name === "pdftocairo" && rotation ? width : height;
      for (const { flags, pixels } of [
        { flags: ["-scale-to", "240"], pixels: [240 * w / Math.max(w, h), 240 * h / Math.max(w, h)] },
        { flags: ["-scale-to-x", "240", "-scale-to-y", "-1"], pixels: [240, 240 * h / w] },
        { flags: ["-scale-to-x", "-1", "-scale-to-y", "120"], pixels: [120 * w / h, 120] },
        { flags: ["-scale-to-x", "240", "-scale-to-y", "120"], pixels: [240, 120] },
        { flags: ["-scale-to-x", "240"], pixels: [240, h * (unit ?? 1)] },
        { flags: ["-scale-to-y", "120"], pixels: [w * (unit ?? 1), 120] },
        { flags: [], pixels: [w * (unit ?? 1), h * (unit ?? 1)] },
      ]) {
        it(`renders ${flags.join(" ") || "fixed DPI"}, UserUnit=${unit}, rotation=${rotation}, crop=${crop}`, async () => {
          const doc = PdfDocument.create(), page = doc.addPage([120, 80]);
          dictSet(page.pageDict, "MediaBox", cosArray([20, 30, 140, 110].map(value => cosNumber(value))));
          if (unit !== undefined) dictSet(page.pageDict, "UserUnit", cosNumber(unit));
          page.setRotation(rotation);
          page.setCropBox(30, 40, 130, 100);
          page.setRawContentStream("1 0 0 rg 60 50 20 20 re f");
          const input = doc.save();
          const args = ["-png", "-singlefile", "-r", "72", ...flags, ...(crop ? ["-cropbox"] : []), "in.pdf", "out"];
          const files = new Map([["in.pdf", input]]);
          expect((await run(args, files)).exitCode).toBe(0);

          const fs = createMemoryFuseFileSystem();
          await writeFuseFile(fs, "/in.pdf", input);
          const argumentValues = createCommandArguments(args);
          let live = 0, peak = 0;
          const result = await command.execute({
            command: name, args: argumentValues.args, argumentValues, cwd: "/", env: { TMPDIR: "/scratch" }, fs,
            signal: new AbortController().signal, stdin: (async function* () {})(),
            stdout: { async write() { throw new Error("Unexpected stdout"); } },
            stderr: { async write() { throw new Error("Unexpected stderr"); } },
            memoryBudget: { reserve(bytes) {
              live += bytes; peak = Math.max(peak, live);
              return () => { live -= bytes; expect(live).toBeGreaterThanOrEqual(0); };
            } },
          });
          expect(result.exitCode).toBe(0);
          expect(peak).toBeGreaterThan(0);
          expect(live).toBe(0);
          expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
          expect(await readFuseFile(fs, "/in.pdf")).toEqual(input);
          expect(files.get("in.pdf")).toEqual(input);

          const buffered = decodePng(files.get("out.png")!);
          const retained = decodePng(await readFuseFile(fs, "/out.png"));
          assert.deepEqual(retained, buffered);
          const [pixelWidth, pixelHeight] = (name === "pdftocairo" && rotation ? [pixels[1], pixels[0]] : pixels) as [number, number];
          expect([buffered.width, buffered.height]).toEqual(rotation ? [pixelHeight, pixelWidth] : [pixelWidth, pixelHeight]);
          // Check PDF coordinates inside and outside the painted rectangle, including
          // the nonzero page origin, CropBox translation and clockwise rotation.
          for (const [x, y, color] of [[70, 60, [255, 0, 0, 255]], [40, 80, [255, 255, 255, 255]]] as const) {
            const px = Math.floor((x - (crop ? 30 : 20)) * pixelWidth / width);
            const py = Math.floor(((crop ? 100 : 110) - y) * pixelHeight / height);
            const at = rotation ? (px * buffered.width + pixelHeight - 1 - py) * 4 : (py * buffered.width + px) * 4;
            expect([...buffered.data.subarray(at, at + 4)]).toEqual(color);
          }
        });
      }
    }
  });
}
