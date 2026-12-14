import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument, cosArray, cosNumber, dictSet } from "@poe-code/pdf-ast";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell, createMemoryFuseFileSystem, qpdfCommands } from "../../src/index.js";
import { runQpdfCli } from "../../src/commands/qpdf/index.js";

// Compact page geometry from native qpdf overlay/underlay comparisons. The green
// rectangle is the visible stamp; red paint beyond its source box must disappear.
for (const scenario of ["media", "media-clipped", "crop", "crop-clipped", "trim", "offset-rotated", "target-trim"]) {
  for (const mode of ["overlay", "underlay"]) for (const route of ["shell", "buffered"]) {
    test(`published qpdf clips ${scenario} ${mode} through ${route}`, async () => {
      const input = PdfDocument.create(), stamp = PdfDocument.create(), expected = PdfDocument.create();
      const page = input.addPage([400, 300]), source = stamp.addPage([100, 80]), reference = expected.addPage([400, 300]);
      const blue = "0 0 1 rg 195 145 10 10 re f 30 40 20 20 re f\n";
      page.setRawContentStream(blue);
      const inset = scenario.startsWith("crop") || scenario === "trim";
      if (inset) dictSet(source.dict, scenario === "trim" ? "TrimBox" : "CropBox", cosArray([20, 20, 80, 60].map(value => cosNumber(value))));
      let origin = "0 0";
      if (scenario === "offset-rotated") {
        dictSet(source.dict, "MediaBox", cosArray([-30, 15, 70, 95].map(value => cosNumber(value))));
        source.setRotation(270);
        page.setRotation(90);
        reference.setRotation(90);
        origin = "-30 15";
      }
      if (scenario === "target-trim") dictSet(page.dict, "TrimBox", cosArray([100, 80, 150, 120].map(value => cosNumber(value))));
      const explicitClip = scenario.endsWith("clipped") ? (inset ? "20 20 60 40 re W n\n" : "0 0 100 80 re W n\n") : "";
      source.setRawContentStream(`q\n${explicitClip}1 0 0 1 ${origin} cm\n1 0 0 rg -30 -20 160 120 re f\n0 1 0 rg 0 0 100 80 re f\nQ\n`);
      const rectangle = scenario === "target-trim" ? "100 80 50 40" : inset ? "170 130 60 40" : "150 110 100 80";
      const green = `0 1 0 rg ${rectangle} re f\n`;
      reference.setRawContentStream(mode === "overlay" ? blue + green : green + blue);
      const files = new Map([["/in.pdf", input.save()], ["/stamp.pdf", stamp.save()]]);
      const args = ["/in.pdf", `--${mode}`, "/stamp.pdf", "--", "/out.pdf"];
      const fs = createMemoryFuseFileSystem();
      const shell = new Shell({ fs }).use(qpdfCommands());
      try {
        let output: Uint8Array;
        if (route === "shell") {
          for (const [name, bytes] of files) await writeFuseFile(fs, name, bytes);
          const result = await shell.exec(`qpdf ${args.join(" ")}`);
          assert.equal(result.exitCode, 0, result.stderr);
          output = await readFuseFile(fs, "/out.pdf");
        } else {
          const result = await runQpdfCli(args, files);
          assert.equal(result.exitCode, 0, result.stderr);
          output = files.get("/out.pdf")!;
        }
        const actual = PdfDocument.load(output).getPage(0).renderToBitmap({ scale: 1, antialiasVector: false });
        const wanted = reference.renderToBitmap({ scale: 1, antialiasVector: false });
        assert.deepEqual([actual.width, actual.height], [wanted.width, wanted.height]);
        assert.ok(Buffer.from(actual.data).equals(Buffer.from(wanted.data)), "Stamp must stay inside its source box, fit the target box, and preserve original paint");
      } finally {
        await shell.dispose();
        await fs.destroy();
      }
    });
  }
}
