import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, dictDelete, dictGet, dictSet, serializeCosDocument } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftkCommand, runPdftkCli } from "./index.js";

// PDFtk-java 3.3.3 imports the unrotated MediaBox as the Form BBox, even
// when its placement uses an inherited CropBox. TrimBox does not clip it.
const cases = [
  { name: "origin", origin: 0, rotation: 0, inherited: false, crop: false, inside: false },
  { name: "shifted", origin: 20, rotation: 0, inherited: false, crop: false, inside: false },
  { name: "rotated", origin: 0, rotation: 90, inherited: false, crop: false, inside: false },
  { name: "inherited rotation", origin: 0, rotation: 270, inherited: true, crop: false, inside: false },
  { name: "inherited media and crop", origin: 0, rotation: 0, inherited: true, crop: true, inside: false },
  { name: "contained", origin: 0, rotation: 0, inherited: false, crop: false, inside: true },
];

for (const fixture of cases) for (const operation of ["stamp", "background", "multistamp", "multibackground"]) for (const retained of [false, true]) {
  it(`${operation} clips ${fixture.name} painting (${retained ? "retained" : "buffered"})`, async () => {
    const target = PdfDocument.create(), source = PdfDocument.create(), next = PdfDocument.create();
    const size: [number, number] = fixture.rotation ? [300, 200] : fixture.crop ? [160, 240] : [200, 300];
    for (let i = 0; i < 3; i++) {
      const page = target.addPage(size);
      dictSet(page.getResourcesDict(), "ColorSpace", cosDict({ Paint: cosName("DeviceGray") }));
      page.setRawContentStream("/Paint cs 0 sc 5 5 5 5 re f\n");
    }
    for (let i = 0; i < 2; i++) {
      const page = source.addPage([100, 100]), o = fixture.origin;
      const parent = source.cos.resolveDict(dictGet(page.dict, "Parent"))!;
      const owner = fixture.inherited ? parent : page.dict;
      dictSet(owner, "MediaBox", cosArray([o, o, o + 100, o + 100].map(n => cosNumber(n))));
      dictSet(owner, "Rotate", cosNumber(fixture.rotation));
      if (fixture.inherited) { dictDelete(page.dict, "MediaBox"); dictDelete(page.dict, "Rotate"); }
      if (fixture.crop) dictSet(owner, "CropBox", cosArray([10, 10, 90, 90].map(n => cosNumber(n))));
      dictSet(page.dict, "TrimBox", cosArray([20, 20, 80, 80].map(n => cosNumber(n))));
      dictSet(page.getResourcesDict(), "ColorSpace", cosDict({ Paint: cosName("DeviceRGB") }));
      page.setRawContentStream(`/Paint cs 0 0 1 sc ${o + 10 + i * 10} ${o + (fixture.inside ? 10 : -10)} ${80 - i * 20} ${fixture.inside ? 80 : 120} re f\n`);
    }
    next.addPage(size).setRawContentStream("0 1 0 rg 0 0 4 4 re f\n");
    const input = target.save(), stamp = serializeCosDocument({ objects: [...source.cos.objects.values()], rootRef: source.cos.rootRef });
    const files = new Map([["in", input], ["source", stamp], ["next", next.save()]]);
    const fs = createMemoryFuseFileSystem();
    try {
      await mkdirFusePath(fs, "/scratch");
      for (const [path, bytes] of files) await writeFuseFile(fs, `/${path}`, bytes);
      for (const args of [["in", operation, "source", "output", "out"], ["out", "stamp", "next", "output", "twice"]]) {
        if (retained) {
          const carrier = createCommandArguments(args);
          const result = await createPdftkCommand().execute({ command: "pdftk", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs,
            signal: new AbortController().signal, stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write(bytes) { throw new Error(new TextDecoder().decode(bytes)); } } });
          expect(result.exitCode).toBe(0);
        } else expect(await runPdftkCli(args, files)).toEqual({ exitCode: 0, stdout: "", stderr: "" });
      }
      const output = PdfDocument.load(retained ? await readFuseFile(fs, "/twice") : files.get("twice")!);
      expect(output.pageCount).toBe(3);
      for (const [i, page] of output.getPages().entries()) {
        expect(page.getMediaBox()).toEqual([0, 0, ...size]);
        expect(page.getCropBox()).toEqual([0, 0, ...size]); expect(page.getRotation()).toBe(0);
        const content = new TextDecoder().decode(page.getRawContentStream());
        expect(content).toContain(`${fixture.origin} ${fixture.origin} 100 100 re W n\n`);
        const pixels = page.renderToBitmap({ scale: 1 });
        const inset = operation.startsWith("multi") && i > 0 ? 20 : 0;
        const bounds = fixture.rotation ? [50, 20 + inset, 250, 180 - inset]
          : fixture.crop ? [inset, 20, 160 - inset, 220]
          : [20 + inset, fixture.inside ? 70 : 50, 180 - inset, fixture.inside ? 230 : 250];
        const actualBounds = [size[0], size[1], 0, 0]; let blue = 0;
        for (let y = 0; y < size[1]; y++) for (let x = 0; x < size[0]; x++) {
          const p = (y * pixels.width + x) * 4;
          if (pixels.data[p] === 0 && pixels.data[p + 1] === 0 && pixels.data[p + 2] === 255) {
            actualBounds[0] = Math.min(actualBounds[0]!, x); actualBounds[1] = Math.min(actualBounds[1]!, y);
            actualBounds[2] = Math.max(actualBounds[2]!, x + 1); actualBounds[3] = Math.max(actualBounds[3]!, y + 1); blue++;
          }
        }
        expect(actualBounds).toEqual(bounds);
        expect(blue).toBe((bounds[2]! - bounds[0]!) * (bounds[3]! - bounds[1]!));
        const pixel = (x: number, y: number) => [...pixels.data.slice((y * pixels.width + x) * 4, (y * pixels.width + x) * 4 + 3)];
        expect(pixel(6, size[1] - 7)).toEqual([0, 0, 0]);
        expect(pixel(1, size[1] - 2)).toEqual([0, 255, 0]);
      }
      expect(files.get("in")).toEqual(input); expect(files.get("source")).toEqual(stamp);
      expect(await readFuseFile(fs, "/in")).toEqual(input); expect(await readFuseFile(fs, "/source")).toEqual(stamp);
      expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
    } finally { await fs.destroy(); }
  });
}
