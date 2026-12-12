import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { expect, it } from "vitest";
import { PdfDocument, cosArray, cosNumber, dictSet } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftkCommand, runPdftkCli } from "./index.js";
import fixtures from "../../../tests/fixtures/media/pdftk-stamp-origins.json" with { type: "json" };

// Matrices captured from PDFtk-java 3.3.3, composing the target's rotation cm
// with the imported source's cm. Native serialization rounds to two decimals.
for (const fixture of fixtures) it.each(["stamp", "multistamp", "background", "multibackground"])(`${fixture.name}: %s uses native page coordinates`, async operation => {
  const target = PdfDocument.create(), source = PdfDocument.create();
  for (const [doc, box, crop, rotation, label] of [
    [target, fixture.target, fixture.targetCrop, fixture.targetRotation, "Target"],
    [source, fixture.source, fixture.sourceCrop, fixture.sourceRotation, "Source"]
  ] as const) {
    const page = doc.addPage();
    dictSet(page.dict, "MediaBox", cosArray(box.map(n => cosNumber(n))));
    dictSet(page.dict, "CropBox", cosArray(crop.map(n => cosNumber(n))));
    dictSet(page.dict, "Rotate", cosNumber(rotation)); page.drawText(label, { x: 30, y: 40 });
  }
  const input = target.save(), stamp = source.save();
  const files = new Map([["in", input], ["source", stamp]]);
  const args = ["in", operation, "source", "output", "out"];
  expect((await runPdftkCli(args, files)).exitCode).toBe(0);
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  await writeFuseFile(fs, "/in", input); await writeFuseFile(fs, "/source", stamp);
  const carrier = createCommandArguments(args);
  const result = await createPdftkCommand().execute({ command: "pdftk", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs, signal: new AbortController().signal, stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} } });
  expect(result.exitCode).toBe(0);
  for (const bytes of [files.get("out")!, await readFuseFile(fs, "/out")]) {
    const doc = PdfDocument.load(bytes), page = doc.getPage(0);
    expect(doc.pageCount).toBe(1); expect(page.getMediaBox()).toEqual(fixture.target);
    expect(page.getCropBox()).toEqual(fixture.targetCrop); expect(page.getRotation()).toBe(fixture.targetRotation);
    const content = new TextDecoder().decode(page.getRawContentStream());
    const matrix = content.split("\n").find(line => line.endsWith(" cm"))?.split(" ").slice(0, 6).map(Number) ?? [1, 0, 0, 1, 0, 0];
    matrix.forEach((value, i) => expect(Math.abs(value - fixture.matrix[i]!)).toBeLessThan(0.011));
    expect(content.indexOf("(Source)") < content.indexOf("(Target)")).toBe(operation.includes("background"));
  }
  expect(files.get("in")).toEqual(input); expect(files.get("source")).toEqual(stamp);
  expect(await readFuseFile(fs, "/in")).toEqual(input); expect(await readFuseFile(fs, "/source")).toEqual(stamp);
});
