import { expect, test } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts";
import { PdfDocument, decodePng } from "@poe-code/pdf-ast";
import { createPdftoppmCommand, runPdftoppmCli } from "./index.js";

// Inclusive red bounds recorded with Poppler 26.12.0 for both image sizes.
const cases = [
  { rotation: 0, size: [192, 128], bounds: [112, 16, 144, 48] },
  { rotation: 90, size: [128, 192], bounds: [80, 112, 112, 144] },
  { rotation: 180, size: [192, 128], bounds: [48, 80, 80, 112] },
  { rotation: 270, size: [128, 192], bounds: [16, 48, 48, 80] },
] as const;

for (const retained of [false, true]) for (const imageSize of [1, 16]) for (const scale of [1, 0.5]) {
  test.each(cases)(`preserves image origins at $rotation degrees (retained=${retained}, image=${imageSize}, scale=${scale})`, async ({ rotation, size, bounds }) => {
    const doc = PdfDocument.create(), page = doc.addPage([192, 128]);
    page.setRotation(rotation);
    const rgb = new Uint8Array(imageSize * imageSize * 3);
    for (let at = 0; at < rgb.length; at += 3) rgb[at] = 255;
    page.drawImage(doc.embedRgbImage(imageSize, imageSize, rgb), { x: 112, y: 80, width: 32, height: 32 });
    const input = doc.save();
    const args = ["-png", "-singlefile", ...(scale === 1 ? ["-r", "72"] : ["-scale-to", "96"]), "/in.pdf", "/out"];
    let output: Uint8Array;
    if (retained) {
      const fs = createMemoryFuseFileSystem();
      try {
        await writeFuseFile(fs, "/in.pdf", input);
        const argumentValues = createCommandArguments(args), stderr: Uint8Array[] = [];
        const result = await createPdftoppmCommand().execute({
          command: "pdftoppm", args: argumentValues.args, argumentValues, cwd: "/", env: {}, fs,
          signal: new AbortController().signal, stdin: (async function* () {})(),
          stdout: { async write() {} }, stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
        });
        expect(result.exitCode).toBe(0);
        expect(stderr).toEqual([]);
        output = await readFuseFile(fs, "/out.png");
      } finally { await fs.destroy(); }
    } else {
      const files = new Map([["/in.pdf", input]]);
      expect(await runPdftoppmCli(args, files)).toEqual({ exitCode: 0, stdout: "", stderr: "" });
      output = files.get("/out.png")!;
    }
    const bitmap = decodePng(output);
    expect([bitmap.width, bitmap.height]).toEqual(size.map(value => value * scale));
    const [left, top, right, bottom] = bounds.map(value => value * scale) as [number, number, number, number];
    const expected = new Uint8Array(bitmap.data.length).fill(255);
    for (let y = top; y <= bottom; y++) for (let x = left; x <= right; x++) {
      const offset = (y * bitmap.width + x) * 4;
      expected[offset + 1] = expected[offset + 2] = 0;
    }
    expect(bitmap.data.findIndex((value, index) => value !== expected[index]), "first differing channel").toBe(-1);
  });
}
