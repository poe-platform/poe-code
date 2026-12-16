import { expect, it } from "vitest";
import { PdfDocument, cosArray, cosNumber, dictSet } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftocairoCommand, runPdftocairoCli } from "./index.js";

// Poppler pdftocairo's print contract: CropBox by default, optional expansion,
// optional shrinking, and lower-left placement with -nocenter. Vector crops
// are points regardless of -r. EPS rejects explicit paper dimensions.
for (const retained of [false, true]) {
  async function run(bytes: Uint8Array, args: string[]) {
    if (!retained) {
      const files = new Map([["in.pdf", bytes]]);
      const result = await runPdftocairoCli([...args, "in.pdf", "out"], files);
      expect(files.get("in.pdf")).toEqual(bytes);
      return { ...result, output: files.get("out") };
    }
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/in.pdf", bytes);
    const argumentValues = createCommandArguments([...args, "in.pdf", "out"]);
    let stdout = "", stderr = "";
    const result = await createPdftocairoCommand().execute({
      command: "pdftocairo", args: argumentValues.args, argumentValues,
      cwd: "/", env: { TMPDIR: "/scratch" }, fs,
      stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      signal: new AbortController().signal,
    });
    expect(await readFuseFile(fs, "/in.pdf")).toEqual(bytes);
    if (result.exitCode === 0) expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
    const output = (await readFuseDirectory(fs, "/")).some(entry => new TextDecoder().decode(entry.name) === "out") ? await readFuseFile(fs, "/out") : undefined;
    return { ...result, stdout, stderr, output };
  }

  it.each([
    { flags: [], paper: 144, left: 36, bottom: 36, size: 72 },
    { flags: ["-expand"], paper: 144, left: 0, bottom: 0, size: 144 },
    { flags: ["-nocenter"], paper: 144, left: 0, bottom: 0, size: 72 },
    { flags: [], paper: 36, left: 0, bottom: 0, size: 36 },
    { flags: ["-noshrink"], paper: 36, left: -18, bottom: -18, size: 72 },
    { flags: ["-noshrink", "-nocenter"], paper: 36, left: 0, bottom: 0, size: 72 },
  ])(`places PDF print content, retained=${retained}: $flags paper=$paper`, async ({ flags, paper, left, bottom, size }) => {
    const doc = PdfDocument.create();
    doc.addPage([72, 72]).setRawContentStream("1 0 0 rg 0 0 72 72 re f 0 0 1 rg 0 0 36 36 re f");
    const result = await run(doc.save(), ["-pdf", "-paperw", String(paper), "-paperh", String(paper), ...flags]);
    expect(result).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
    const page = PdfDocument.load(result.output!).getPage(0);
    expect(page.getSize()).toEqual({ width: paper, height: paper });
    const bitmap = page.renderToBitmap({ scale: 1 });
    for (const y of [1, Math.floor(paper / 4), Math.floor(paper / 2), paper - 2]) for (const x of [1, Math.floor(paper / 4), Math.floor(paper / 2), paper - 2]) {
      const py = paper - 1 - y;
      const inside = x >= left && x < left + size && py >= bottom && py < bottom + size;
      const blue = x < left + size / 2 && py < bottom + size / 2;
      const expected = inside ? blue ? [0, 0, 255] : [255, 0, 0] : [255, 255, 255];
      expect([...bitmap.data.subarray((y * paper + x) * 4, (y * paper + x) * 4 + 3)]).toEqual(expected);
    }
  });

  it.each([false, true])(`uses the selected page box, retained=${retained}, nocrop=%s`, async noCrop => {
    const doc = PdfDocument.create();
    const page = doc.addPage([144, 144]);
    dictSet(page.pageDict, "CropBox", cosArray([36, 36, 108, 108].map(value => cosNumber(value))));
    page.setRawContentStream("1 0 0 rg 0 0 144 144 re f 0 0 1 rg 36 36 72 72 re f");
    for (const format of ["pdf", "ps", "eps"]) {
      const result = await run(doc.save(), [`-${format}`, "-r", "72", ...(noCrop ? ["-nocrop"] : [])]);
      expect(result).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
      const size = noCrop ? 144 : 72;
      if (format === "pdf") {
        const output = PdfDocument.load(result.output!).getPage(0);
        expect(output.getSize()).toEqual({ width: size, height: size });
        expect([...output.renderToBitmap({ scale: 1 }).data.subarray(0, 3)]).toEqual(noCrop ? [255, 0, 0] : [0, 0, 255]);
      } else {
        const text = new TextDecoder().decode(result.output);
        expect(text).toContain(`%%BoundingBox: 0 0 ${size} ${size}\n`);
        expect(text).toContain(`0 0 ${size} ${size} rectclip`);
        expect(text).toContain(noCrop ? "0 0 translate" : "-36 -36 translate");
        expect(text).toContain("0 0 1 setrgbcolor");
        expect(text).not.toContain("colorimage");
      }
    }
  });

  it.each([0, 90, 180, 270] as const)(`places rotated cropped PDF pages at the lower-left, retained=${retained}: %s`, async rotation => {
    const doc = PdfDocument.create(), page = doc.addPage([144, 216]);
    dictSet(page.pageDict, "MediaBox", cosArray([20, 30, 164, 246].map(value => cosNumber(value))));
    dictSet(page.pageDict, "CropBox", cosArray([56, 66, 128, 174].map(value => cosNumber(value))));
    page.setRotation(rotation);
    page.setRawContentStream("1 0 0 rg 56 66 72 108 re f");
    const result = await run(doc.save(), ["-pdf", "-nocenter", "-paperw", "144", "-paperh", "216"]);
    expect(result).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
    const bitmap = PdfDocument.load(result.output!).getPage(0).renderToBitmap({ scale: 1 });
    const sideways = rotation === 90 || rotation === 270;
    expect([bitmap.width, bitmap.height]).toEqual(sideways ? [216, 144] : [144, 216]);
    const pixel = (x: number, y: number) => [...bitmap.data.subarray((y * bitmap.width + x) * 4, (y * bitmap.width + x) * 4 + 3)];
    expect(pixel(1, bitmap.height - 2)).toEqual([255, 0, 0]);
    expect(pixel(sideways ? 106 : 70, bitmap.height - (sideways ? 70 : 106))).toEqual([255, 0, 0]);
    expect(pixel(1, 1)).toEqual([255, 255, 255]);
    expect(pixel(sideways ? 109 : 73, bitmap.height - 2)).toEqual([255, 255, 255]);
  });

  it.each(["ps", "eps"])(`uses point crops at 150 DPI in %s, retained=${retained}`, async format => {
    const doc = PdfDocument.create();
    doc.addPage([144, 144]).setRawContentStream("1 0 0 rg 0 0 144 144 re f 0 0 1 rg 72 0 72 72 re f");
    const result = await run(doc.save(), [`-${format}`, "-r", "150", "-x", "72", "-y", "72", "-W", "72", "-H", "72"]);
    expect(result).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
    const text = new TextDecoder().decode(result.output);
    expect(text).toContain("36 36 translate\n1 1 scale\n0 0 72 72 rectclip\n-72 0 translate\n");
    expect(text).toContain("0 0 1 setrgbcolor");
    expect(text).not.toContain("colorimage");
    const lowerResolution = await run(doc.save(), [`-${format}`, "-r", "72", "-x", "72", "-y", "72", "-W", "72", "-H", "72"]);
    expect(lowerResolution.output).toEqual(result.output);
  });

  it(`uses requested PS paper and placement, retained=${retained}`, async () => {
    const doc = PdfDocument.create();
    doc.addPage([72, 72]);
    const result = await run(doc.save(), ["-ps", "-r", "72", "-paperw", "144", "-paperh", "216", "-expand", "-nocenter"]);
    expect(result).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
    const text = new TextDecoder().decode(result.output);
    expect(text).toContain("%%BoundingBox: 0 0 144 216\n");
    expect(text).toContain("/PageSize [144 216]");
    expect(text).toContain("0 0 translate\n2 2 scale\n");
  });

  it.each([["-paper", "A4"], ["-paperw", "72", "-paperh", "144"], ["-origpagesizes"]])(`rejects EPS paper options without creating output, retained=${retained}: %j`, async (...flags) => {
    const doc = PdfDocument.create(); doc.addPage([72, 72]);
    const result = await run(doc.save(), ["-eps", ...flags]);
    expect(result).toEqual({ exitCode: 99, stdout: "", stderr: "Error: page size options may not be used with eps output.\n", output: undefined });
  });
}
