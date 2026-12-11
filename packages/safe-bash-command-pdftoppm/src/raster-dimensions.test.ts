import { describe, expect, it } from "vitest";
import { PdfDocument, cosNumber, dictSet, decodePng } from "@poe-code/pdf-ast";
import { runPdftocairoCli, runPdftoppmCli } from "./index.js";

for (const run of [runPdftoppmCli, runPdftocairoCli]) {
  describe(run.name, () => {
    for (const unit of [undefined, 1, 2, 0.5]) for (const rotation of [0, 90] as const) for (const crop of [false, true]) {
      it(`renders physical DPI with UserUnit=${unit}, rotation=${rotation}, crop=${crop}`, async () => {
        const doc = PdfDocument.create();
        const page = doc.addPage([180, 120]);
        if (unit !== undefined) dictSet(page.pageDict, "UserUnit", cosNumber(unit));
        page.setRotation(rotation);
        page.setCropBox(20, 10, 120, 90);
        page.setRawContentStream("1 0 0 rg 0 0 180 120 re f");
        const input = doc.save();
        const files = new Map([["in.pdf", input]]);
        const result = await run(["-png", "-singlefile", "-r", "144", ...(crop ? ["-cropbox"] : []), "in.pdf", "out"], files);
        expect(result.exitCode).toBe(0);
        const image = decodePng(files.get("out.png")!);
        const scale = 2 * (unit ?? 1);
        const width = (crop ? 100 : 180) * scale, height = (crop ? 80 : 120) * scale;
        expect([image.width, image.height]).toEqual(rotation ? [height, width] : [width, height]);
        const center = (Math.floor(image.height / 2) * image.width + Math.floor(image.width / 2)) * 4;
        expect([...image.data.slice(center, center + 4)]).toEqual([255, 0, 0, 255]);
        expect(files.get("in.pdf")).toEqual(input);
      });
    }

    it.each([
      { size: 120, args: [], width: 250, height: 250 },
      { size: 120, args: ["-rx", "75", "-ry", "150"], width: 125, height: 250 },
      { size: 100, args: ["-r", "150"], width: 209, height: 209 },
      { size: 100, args: ["-r", "96"], width: 134, height: 134 },
      { size: 1, args: ["-r", "96"], width: 2, height: 2 },
      { size: 1, args: ["-r", "150"], width: 3, height: 3 },
      { size: 100, args: ["-r", "72"], width: 100, height: 100 },
      { size: 1, args: ["-r", "72"], width: 1, height: 1 },
      { size: 100, args: ["-rx", "96", "-ry", "150"], width: 134, height: 209 },
    ])("rounds $size pt at $args up to $width x $height", async ({ size, args, width, height }) => {
      const doc = PdfDocument.create();
      doc.addPage([size, size]);
      const files = new Map([["in.pdf", doc.save()]]);
      const result = await run(["-png", "-singlefile", ...args, "in.pdf", "out"], files);
      expect(result.exitCode).toBe(0);
      expect(decodePng(files.get("out.png")!)).toMatchObject({ width, height });
    });

    it("rounds scaled pixel extents up", async () => {
      const doc = PdfDocument.create();
      doc.addPage([216, 144]);
      const files = new Map([["in.pdf", doc.save()]]);
      const result = await run(["-png", "-singlefile", "-scale-to", "100", "in.pdf", "out"], files);
      expect(result.exitCode).toBe(0);
      expect(decodePng(files.get("out.png")!)).toMatchObject({ width: run === runPdftoppmCli ? 100 : 101, height: 67 });
    });
  });
}
