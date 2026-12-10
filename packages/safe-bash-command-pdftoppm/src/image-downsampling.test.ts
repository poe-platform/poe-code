import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { PdfDocument, decodePng } from "@poe-code/pdf-ast";
import { createPdftoppmCommand, runPdftoppmCli, runPdftoppmCliSync } from "./index.js";

const input = readFileSync(new URL("../../pdf-ast/src/fixtures/pdfjs-blendmode.pdf", import.meta.url));
async function retained(args: string[], files: Map<string, Uint8Array>) {
  const fs = createMemoryFuseFileSystem();
  for (const [name, bytes] of files) await writeFuseFile(fs, `/${name}`, bytes);
  const argumentValues = createCommandArguments(args);
  const result = await createPdftoppmCommand().execute({
    command: "pdftoppm", args: argumentValues.args, argumentValues, cwd: "/", env: {}, fs: fs,
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { async write() {} }, stderr: { async write() {} },
  });
  files.set("page.png", await readFuseFile(fs, "/page.png"));
  return result;
}

const blendSamples = [
  [173, 82, 70, 192, 186, 185, 198, 198, 200, 188, 161, 139, 203, 141, 108, 185, 137, 99, 213, 204, 199, 164, 119, 101, 137, 64, 38],
  [72, 26, 18, 105, 71, 29, 0, 61, 18, 33, 35, 24, 79, 70, 57, 67, 53, 38, 79, 161, 12, 105, 81, 75, 0, 39, 5],
  [208, 139, 120, 227, 213, 197, 198, 216, 205, 201, 183, 160, 224, 199, 186, 211, 184, 159, 229, 245, 203, 223, 213, 216, 137, 182, 73],
  [145, 53, 37, 199, 142, 59, 0, 122, 36, 67, 71, 49, 159, 142, 117, 134, 107, 76, 158, 234, 24, 191, 170, 177, 0, 109, 11],
  [107, 82, 68, 140, 98, 41, 0, 79, 23, 46, 57, 45, 100, 128, 108, 93, 100, 98, 95, 202, 16, 164, 119, 101, 0, 64, 38],
  [173, 83, 70, 192, 186, 185, 198, 198, 200, 188, 161, 139, 203, 141, 135, 185, 137, 99, 213, 204, 199, 164, 175, 190, 137, 157, 40],
  [255, 122, 93, 255, 255, 149, 0, 255, 106, 175, 154, 98, 255, 255, 234, 255, 216, 160, 255, 255, 72, 255, 255, 255, 0, 209, 47],
  [37, 0, 0, 103, 40, 0, 0, 29, 0, 0, 0, 0, 61, 26, 0, 32, 0, 0, 64, 189, 0, 114, 84, 91, 0, 0, 0],
  [160, 53, 37, 199, 171, 138, 141, 177, 155, 146, 110, 64, 192, 142, 114, 167, 112, 76, 203, 234, 151, 191, 163, 150, 19, 78, 11],
  [127, 64, 46, 164, 125, 68, 0, 113, 49, 75, 73, 50, 134, 133, 126, 120, 104, 85, 135, 216, 36, 175, 172, 180, 0, 127, 17],
  [66, 1, 2, 52, 88, 144, 198, 119, 177, 142, 104, 94, 103, 13, 27, 92, 37, 1, 118, 2, 183, 0, 56, 89, 137, 93, 2],
  [135, 112, 101, 122, 142, 167, 198, 155, 187, 167, 147, 135, 144, 128, 129, 144, 130, 121, 150, 83, 191, 118, 131, 141, 137, 143, 67],
  [114, 79, 75, 165, 80, 66, 40, 40, 119, 57, 50, 45, 137, 114, 102, 101, 97, 94, 240, 120, 54, 187, 168, 161, 183, 67, 26],
  [138, 74, 35, 107, 104, 100, 48, 50, 48, 26, 71, 22, 65, 141, 160, 41, 127, 102, 144, 153, 139, 151, 177, 214, 36, 135, 61],
  [154, 63, 51, 108, 102, 101, 49, 49, 51, 73, 46, 24, 167, 105, 72, 136, 88, 50, 156, 147, 142, 206, 161, 143, 151, 78, 52],
  [126, 102, 87, 224, 182, 125, 149, 228, 172, 161, 172, 160, 136, 164, 171, 142, 149, 147, 157, 255, 84, 122, 133, 148, 0, 134, 35],
];

// Poppler 26: complete Normal-panel interiors, including both soft-masked images.
it.each([
  [1000, "f52184af398980dbd8f79d69f17f16b6b6db11feffa7932bd9079561e81f8cd9"],
  [2000, "0fb7700924129b9cafba66d759f87d46933a3c967b2cd6611c507100c5c1c42d"],
] as const)("matches native image sampling at %i pixels", async (size, expected) => {
  for (const run of size === 1000 ? [runPdftoppmCli, runPdftoppmCliSync, retained] : [runPdftoppmCliSync]) {
    const files = new Map<string, Uint8Array>([["input.pdf", input]]);
    const crop = size === 2000 ? ["-x", "204", "-y", "136", "-W", "188", "-H", "188"] : [];
    expect((await run(["-scale-to", String(size), ...crop, "-singlefile", "-png", "input.pdf", "page"], files)).exitCode).toBe(0);
    const bitmap = decodePng(files.get("page.png")!);
    const hash = createHash("sha256"), scale = size / 1000;
    const left = size === 2000 ? 0 : 102, top = size === 2000 ? 0 : 68;
    for (let y = top; y < top + 94 * scale; y++) hash.update(bitmap.data.subarray((y * bitmap.width + left) * 4, (y * bitmap.width + left + 94 * scale) * 4));
    expect(hash.digest("hex"), run.name).toBe(expected);
    if (size === 1000) {
      const panels: string[] = [];
      let panel = 0;
      for (const x of [102, 270]) for (const y of [68, 169, 270, 371, 472, 573, 674, 775]) {
        const rgb: number[] = [];
        for (const dy of [15, 45, 75]) for (const dx of [15, 45, 75]) {
          const at = ((y + dy) * bitmap.width + x + dx) * 4;
          rgb.push(...bitmap.data.subarray(at, at + 3));
        }
        // Existing blend arithmetic differs by at most four byte levels from Poppler.
        rgb.forEach((value, c) => expect(Math.abs(value - blendSamples[panel]![c]!)).toBeLessThanOrEqual(4));
        panels.push(rgb.join(","));
        panel++;
      }
      expect(new Set(panels).size).toBe(16);
    }
  }
});

// Independent native crops cover odd groups, reductions in one axis, and
// enlargement in the other axis (which repeats pixels instead of interpolating).
it.each([
  [4, 3, "d68a87e81afd16408b14ef1d3b7725122412ccc8c2f68636eb0e0a6dcb8ea7b6"],
  [17, 3, "2e8635fcb4979a82c5adc68ce2e3a831e5975d73aa2f63a13c44bb104b2c10f2"],
  [4, 12, "d47f903ec154d2133d6fb9ddd76af0e1a82442b655a855135e6b80b71e18b687"],
  [3, 2, "6a5771165293098b063c700c67b445573449224765b1c412ebbd495fd3144191"],
] as const)("matches native asymmetric reduction to %ix%i", async (width, height, expected) => {
  const doc = PdfDocument.create(), page = doc.addPage([22, 18]);
  const rgb = Uint8Array.from({ length: 13 * 9 * 3 }, (_, i) => i * 31 % 256);
  page.drawImage(doc.embedRgbImage(13, 9, rgb), { x: 2, y: 2, width: width - 1, height: height - 1 });
  for (const run of [runPdftoppmCli, runPdftoppmCliSync, retained]) {
    const files = new Map([["input.pdf", doc.save()]]);
    expect((await run(["-r", "72", "-singlefile", "-png", "input.pdf", "page"], files)).exitCode).toBe(0);
    const bitmap = decodePng(files.get("page.png")!), hash = createHash("sha256");
    for (let y = 17 - height; y < 17; y++) hash.update(bitmap.data.subarray((y * 22 + 2) * 4, (y * 22 + 2 + width) * 4));
    expect(hash.digest("hex"), run.name).toBe(expected);
  }
});
