import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli } from "./index.js";

const original = readFileSync(new URL("./fixtures/percent-stacked-area-chart.ods", import.meta.url));
for (const route of ["command", "async"]) it(`preserves embedded bitmap area and legend fills (${route})`, async () => {
  const pictures: Uint8Array[] = [];
  for (const solid of [false, true]) {
    const entries = readZipArchiveEntries(original);
    if (solid) entries.set("Object 1/content.xml", new TextEncoder().encode(new TextDecoder().decode(entries.get("Object 1/content.xml")!)
      .replace('draw:fill="bitmap"', 'draw:fill="solid" draw:fill-color="#ff00ff"')));
    const source = createStoredZipArchive(Object.fromEntries(entries)), files = new Map([["/chart.ods", source]]);
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/chart.ods", source);
    const args = ["--headless", "--convert-to", "pdf", "/chart.ods"];
    let stderr = "";
    const result = route === "async" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    const pdf = PdfDocument.load(route === "async" ? files.get("/chart.pdf")! : await readFuseFile(fs, "/chart.pdf"));
    assert.equal(pdf.pageCount, 2);
    const images = [0, 1].map(page => pdf.getPage(page).evaluateDisplayList().images[0]!);
    assert.deepEqual(images[0]!.decodedRgba, images[1]!.decodedRgba, "both page fragments use the preserved chart");
    pictures.push(images[0]!.decodedRgba!);
    if (solid) {
      const bitmap = pictures[0]!, control = pictures[1]!;
      for (const legend of [false, true]) {
        let black = 0, white = 0, total = 0;
        for (let i = 0; i < control.length; i += 4) {
          const x = (i / 4) % images[0]!.width;
          if ((x > 19.427 * 72 / 2.54 * 2) !== legend) continue;
          if (control[i] !== 255 || control[i + 1] !== 0 || control[i + 2] !== 255) continue;
          total++;
          if (bitmap[i]! < 80 && bitmap[i + 1]! < 80 && bitmap[i + 2]! < 80) black++;
          if (bitmap[i]! > 175 && bitmap[i + 1]! > 175 && bitmap[i + 2]! > 175) white++;
        }
        assert.ok(total > (legend ? 50 : 1000), "magenta control identifies the series fill");
        assert.ok(black > total * 0.1 && white > total * 0.1, `${legend ? "legend" : "area"} retains black and white bitmap pixels`);
      }
    }
  }
});

for (const [name, replacement] of [
  ["missing definition", 'draw:fill="bitmap"'],
  ["unsupported fill", 'draw:fill="unknown"'],
  ["unsupported offset", 'draw:fill="bitmap" draw:fill-image-ref-point-x="25%"']
]) it(`rejects ${name} instead of substituting a palette color`, async () => {
  const entries = readZipArchiveEntries(original);
  entries.set("Object 1/content.xml", new TextEncoder().encode(new TextDecoder().decode(entries.get("Object 1/content.xml")!)
    .replace('draw:fill="bitmap"', replacement!)));
  if (name === "missing definition") entries.set("Object 1/styles.xml", new TextEncoder().encode(new TextDecoder().decode(entries.get("Object 1/styles.xml")!)
    .replace('draw:name="Excel_20_bitmap_20_3"', 'draw:name="missing"')));
  const files = new Map([["/chart.ods", createStoredZipArchive(Object.fromEntries(entries))]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/chart.ods"], files);
  assert.notEqual(result.exitCode, 0);
  assert.ok(result.stderr.includes(name === "missing definition" ? "Missing Calc chart bitmap definition" : "Unsupported Calc chart"), result.stderr);
  assert.equal(files.has("/chart.pdf"), false);
});
