import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument, cosArray, cosNumber, dictSet } from "@poe-code/pdf-ast";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell, createMemoryFuseFileSystem, qpdfCommands } from "../../src/index.js";
import { pdftoppmCommands } from "../../src/commands/pdftoppm/index.js";

// Compact page geometry from native qpdf overlay/underlay comparisons. The green
// rectangle is the visible stamp; red paint beyond its source box must disappear.
for (const scenario of ["media", "media-clipped", "crop", "crop-clipped", "trim", "offset-rotated", "target-trim"]) {
  for (const mode of ["overlay", "underlay"]) {
    test(`published qpdf clips ${scenario} ${mode} through the shell`, async () => {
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
      // Upstream QPDF wraps original page content in a form clipped to TrimBox.
      const retained = scenario === "target-trim" ? "" : blue;
      reference.setRawContentStream(mode === "overlay" ? retained + green : green + retained);
      const files = new Map([["/in.pdf", input.save()], ["/stamp.pdf", stamp.save()]]);
      const args = ["/in.pdf", `--${mode}`, "/stamp.pdf", "--", "/out.pdf"];
      const fs = createMemoryFuseFileSystem();
      const shell = new Shell({ fs }).use(qpdfCommands()).use(pdftoppmCommands());
      try {
        for (const [name, bytes] of files) await writeFuseFile(fs, name, bytes);
        const result = await shell.exec(`qpdf ${args.join(" ")}`);
        assert.equal(result.exitCode, 0, result.stderr);
        await writeFuseFile(fs, "/expected.pdf", expected.save());
        for (const name of ["out", "expected"]) {
          const rendered = await shell.exec(`pdftoppm -r 72 -aa no -aaVector no -singlefile /${name}.pdf /${name}`);
          assert.equal(rendered.exitCode, 0, rendered.stderr);
        }
        assert.deepEqual(await readFuseFile(fs, "/out.ppm"), await readFuseFile(fs, "/expected.ppm"),
          "Stamp must stay inside its source box, fit the target box, and preserve original paint");
      } finally {
        await shell.dispose();
        await fs.destroy();
      }
    });
  }
}
