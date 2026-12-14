import { findPackageJSON } from "node:module";
import { dirname, join } from "node:path";
import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, cosArray, cosNumber, dictDelete, dictGet, dictSet, serializeCosDocument } from "../packages/pdf-ast/src/index.js";

// Exercise the current producer before advancing the consumer's published pin.
const dependency = findPackageJSON("@poe-code/pdf-ast", new URL("../packages/safe-bash-command-qpdf/src/index.ts", import.meta.url))!;
vi.doMock(join(dirname(dependency), "dist/index.js"), () => import("../packages/pdf-ast/src/index.js"));
const { createQpdfCommand, runQpdfCli } = await import("../packages/safe-bash-command-qpdf/src/index.js");

const cases = [
  { name: "source media clip", sourceBox: [0, 0, 100, 80], matrix: "1 0 0 1 100 60" },
  { name: "source crop clip", sourceBox: [0, 0, 100, 80], sourceCrop: [20, 20, 80, 60], matrix: "1 0 0 1 100 60" },
  { name: "source trim clip", sourceBox: [0, 0, 100, 80], sourceTrim: [10, 10, 70, 50], matrix: "1 0 0 1 110 70" },
  { name: "source trim before crop", sourceBox: [0, 0, 100, 80], sourceCrop: [20, 20, 80, 60], sourceTrim: [10, 10, 70, 50], matrix: "1 0 0 1 110 70" },
  { name: "source inherited crop", sourceBox: [0, 0, 100, 80], sourceCrop: [20, 20, 80, 60], sourceInherited: true, matrix: "1 0 0 1 100 60" },
  { name: "source indirect trim", sourceBox: [0, 0, 100, 80], sourceTrim: [10, 10, 70, 50], sourceIndirect: true, matrix: "1 0 0 1 110 70" },
  { name: "source translated rotated clip", sourceBox: [30, 40, 130, 120], sourceRotation: 90, matrix: "0 -1 1 0 70 180" },
  { name: "source rotated inherited crop", sourceBox: [30, 40, 130, 120], sourceCrop: [50, 60, 110, 100], sourceRotation: 90, sourceInherited: true, sourceUnit: 2, matrix: "0 -2 2 0 -10 260" },
  { name: "source explicit media clip", sourceBox: [0, 0, 100, 80], sourceClip: "0 0 100 80 re W n", matrix: "1 0 0 1 100 60" },
  { name: "source explicit crop clip", sourceBox: [0, 0, 100, 80], sourceCrop: [20, 20, 80, 60], sourceClip: "20 20 60 40 re W n", matrix: "1 0 0 1 100 60" },
  { name: "media fallback", matrix: "1 0 0 1 0 0" },
  { name: "crop fallback", crop: [60, 40, 240, 160], matrix: "0.6 0 0 0.6 60 40" },
  { name: "explicit trim", trim: [60, 40, 240, 160], matrix: "0.6 0 0 0.6 60 40" },
  { name: "trim before crop", crop: [30, 20, 270, 180], trim: [60, 40, 240, 160], matrix: "0.6 0 0 0.6 60 40" },
  { name: "inherited crop", crop: [60, 40, 240, 160], inherited: true, matrix: "0.6 0 0 0.6 60 40" },
  { name: "explicit trim with inherited crop", crop: [30, 20, 270, 180], trim: [60, 40, 240, 160], inherited: true, matrix: "0.6 0 0 0.6 60 40" },
  { name: "indirect trim", trim: [60, 40, 240, 160], indirect: true, matrix: "0.6 0 0 0.6 60 40" },
  { name: "rotated crop", crop: [60, 40, 240, 160], rotation: 90, matrix: "0 0.4 -0.4 0 190 40" },
  { name: "physical size within crop", crop: [60, 40, 240, 160], unit: 3, matrix: "0.333333 0 0 0.333333 100 66.666667" },
  { name: "shrink within crop with unequal units", crop: [60, 40, 240, 160], sourceUnit: 2, matrix: "0.6 0 0 0.6 60 40" },
  { name: "offset stamp and crop", crop: [60, 40, 240, 160], sourceBox: [30, 20, 330, 220], matrix: "0.6 0 0 0.6 42 28" },
  { name: "do not enlarge", crop: [60, 40, 240, 160], sourceBox: [0, 0, 60, 40], matrix: "1 0 0 1 120 80" },
];

for (const fixture of cases) for (const mode of ["overlay", "underlay"]) for (const retained of [false, true]) {
  it(`${mode}: ${fixture.name} (${retained ? "retained" : "buffered"})`, async () => {
    const base = PdfDocument.create(), stamp = PdfDocument.create();
    const page = base.addPage([300, 200]), other = stamp.addPage([300, 200]);
    const parent = base.cos.resolveDict(dictGet(page.dict, "Parent"))!;
    for (const [key, value] of [["CropBox", fixture.crop], ["TrimBox", fixture.trim]] as const) if (value) {
      const box = cosArray(value.map(n => cosNumber(n)));
      dictSet(fixture.inherited && key === "CropBox" ? parent : page.dict, key, fixture.indirect ? base.cos.allocateObject(box) : box);
    }
    if (fixture.inherited) {
      dictSet(parent, "MediaBox", dictGet(page.dict, "MediaBox")!);
      dictDelete(page.dict, "MediaBox");
    }
    if (fixture.rotation) dictSet(page.dict, "Rotate", cosNumber(fixture.rotation));
    if (fixture.unit) dictSet(page.dict, "UserUnit", cosNumber(fixture.unit));
    if (fixture.sourceUnit) dictSet(other.dict, "UserUnit", cosNumber(fixture.sourceUnit));
    if (fixture.sourceBox) dictSet(other.dict, "MediaBox", cosArray(fixture.sourceBox.map(n => cosNumber(n))));
    const sourceParent = stamp.cos.resolveDict(dictGet(other.dict, "Parent"))!;
    for (const [key, value] of [["CropBox", fixture.sourceCrop], ["TrimBox", fixture.sourceTrim]] as const) if (value) {
      const box = cosArray(value.map(n => cosNumber(n)));
      dictSet(fixture.sourceInherited && key === "CropBox" ? sourceParent : other.dict, key,
        fixture.sourceIndirect ? stamp.cos.allocateObject(box) : box);
    }
    if (fixture.sourceRotation) dictSet(fixture.sourceInherited ? sourceParent : other.dict, "Rotate", cosNumber(fixture.sourceRotation));
    if (fixture.sourceInherited) {
      dictSet(sourceParent, "MediaBox", dictGet(other.dict, "MediaBox")!);
      dictDelete(other.dict, "MediaBox");
    }
    const targetContent = "0 0 0 rg 140 90 20 20 re f";
    const sourceContent = `q ${fixture.sourceClip ?? ""} 1 0 0 rg -30 -20 390 280 re f 0 1 0 rg 0 0 100 80 re f 0 0 0 rg 10 10 5 5 re f Q`;
    page.setRawContentStream(new TextEncoder().encode(targetContent));
    other.setRawContentStream(new TextEncoder().encode(sourceContent));
    // Serialize the existing tree so inherited boxes remain inherited on input.
    const input = serializeCosDocument({ objects: [...base.cos.objects.values()], rootRef: base.cos.rootRef });
    const source = serializeCosDocument({ objects: [...stamp.cos.objects.values()], rootRef: stamp.cos.rootRef }), args = ["in.pdf", `--${mode}`, "stamp.pdf", "--", "out.pdf"];
    let output: Uint8Array;
    if (retained) {
      const fs = createMemoryFuseFileSystem();
      try {
        await mkdirFusePath(fs, "/scratch");
        await writeFuseFile(fs, "/in.pdf", input); await writeFuseFile(fs, "/stamp.pdf", source);
        const result = await createQpdfCommand().execute({ command: "qpdf", args, cwd: "/", env: { TMPDIR: "/scratch" }, fs,
          signal: new AbortController().signal, stdin: (async function* (): AsyncGenerator<Uint8Array> {})(),
          stdout: { async write() { throw new Error("Unexpected stdout"); } },
          stderr: { async write(bytes) { throw new Error(new TextDecoder().decode(bytes)); } },
        });
        expect(result.exitCode).toBe(0); output = await readFuseFile(fs, "/out.pdf");
        expect(await readFuseFile(fs, "/in.pdf")).toEqual(input);
        expect(await readFuseFile(fs, "/stamp.pdf")).toEqual(source);
        expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
      } finally { await fs.destroy(); }
    } else {
      const files = new Map([["in.pdf", input], ["stamp.pdf", source]]);
      expect(await runQpdfCli(args, files)).toEqual({ exitCode: 0, stdout: "", stderr: "" });
      output = files.get("out.pdf")!;
      expect(files.get("in.pdf")).toEqual(input); expect(files.get("stamp.pdf")).toEqual(source);
    }
    const document = PdfDocument.load(output), result = document.getPage(0);
    const [x0, y0, x1, y1] = fixture.sourceTrim ?? fixture.sourceCrop ?? fixture.sourceBox ?? [0, 0, 300, 200];
    const target = `q\n${targetContent}\nQ\n`, overlay = `q\n${fixture.matrix} cm\n${x0} ${y0} ${x1! - x0!} ${y1! - y0!} re W n\n${sourceContent}\nQ\n`;
    expect(new TextDecoder().decode(result.getRawContentStream())).toBe(mode === "overlay" ? target + overlay : overlay + target);
    expect(document.pageCount).toBe(1);
    expect(result.getMediaBox()).toEqual([0, 0, 300, 200]);
    expect(result.getCropBox()).toEqual(fixture.crop ?? [0, 0, 300, 200]);
    expect(result.getRotation()).toBe(fixture.rotation ?? 0);
    const unit = document.cos.resolve(dictGet(result.dict, "UserUnit"));
    expect(unit?.kind === "number" ? unit.value : undefined).toBe(fixture.unit);
    expect(result.getTrimBox()).toEqual(fixture.trim ?? fixture.crop ?? [0, 0, 300, 200]);
  });
}
