import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { test } from "node:test";
import { decodePng, PdfDocument, cosArray, cosNumber, dictSet } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftohtmlCommand, runPdftohtmlCli, runPdftohtmlCliSync } from "./index.js";

async function outputs(input: Uint8Array, args: string[], output: string) {
  const markup: { html: string; background?: ReturnType<typeof decodePng> }[] = [];
  for (const run of [runPdftohtmlCliSync, runPdftohtmlCli]) {
    const files = new Map([["input.pdf", input]]);
    const result = await run(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    markup.push({ html: new TextDecoder().decode(files.get(output)), ...(files.has("report001.png") ? { background: decodePng(files.get("report001.png")!) } : {}) });
  }
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.pdf", input);
  const argumentValues = createCommandArguments(args);
  let stderr = "";
  const result = await createPdftohtmlCommand().execute({
    command: "pdftohtml", args: argumentValues.args, argumentValues, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 0, stderr);
  markup.push({ html: new TextDecoder().decode(await readFuseFile(fs, "/" + output)), ...((await readFuseDirectory(fs, "/")).some(entry => new TextDecoder().decode(entry.name) === "report001.png") ? { background: decodePng(await readFuseFile(fs, "/report001.png")) } : {}) });
  assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
  return markup;
}

for (const mode of [["-xml"], ["-s", "-noframes"], ["-c", "-noframes"], ["-c"]]) {
  for (const zoom of [1.5, 3]) test(`image occurrences retain placement (${mode}, zoom=${zoom})`, async () => {
    const doc = PdfDocument.create(), page = doc.addPage([61.2, 79.2]);
    const image = doc.embedRgbImage(2, 3, new Uint8Array(18).fill(160));
    page.drawImage(image, { x: 14.6, y: 26.96, width: 32, height: 48 });
    page.drawImage(image, { x: 2, y: 3, width: 4, height: 6 });
    const args = [...mode, "-zoom", String(zoom), "input.pdf", mode.includes("-xml") ? "report.xml" : "report.html"];
    const output = mode.includes("-xml") ? "report.xml" : mode.length === 1 && mode[0] === "-c" ? "report-1.html" : "report.html";
    for (const { html: markup, background } of await outputs(doc.save(), args, output)) {
      if (background) {
        assert.equal(markup.split("<img ").length, 2);
        for (const [x, y, value] of [[15, 5, 160], [2.5, 71, 160], [0.5, 0.5, 255]]) {
          assert.equal(background.data[(Math.round(y! * zoom) * background.width + Math.round(x! * zoom)) * 4], value);
        }
        continue;
      }
      for (const [index, left, top, width, height] of [[1, 14.6, 4.24, 32, 48], [2, 2, 70.2, 4, 6]]) {
        const tag = markup.match(new RegExp(`<(?:image|img)[^>]*src="report-1_${index}\\.png"[^>]*>`))?.[0];
        assert.ok(tag, markup);
        assert.ok(tag.includes(`width="${Math.round(width! * zoom)}" height="${Math.round(height! * zoom)}"`), tag);
        if (mode.includes("-xml")) {
          assert.ok(tag.includes(`top="${Math.round(top! * zoom)}" left="${Math.round(left! * zoom)}"`), tag);
        } else {
          assert.ok(tag.includes(`position:absolute;left:${Math.round(left! * zoom)}px;top:${Math.round(top! * zoom)}px;`), tag);
        }
      }
    }
  });
}

for (const [rotation, zoom, top, left, width, height] of [
  [0, 1, -1, -1, 617, 796],
  [0, 1.5, -2, -2, 925, 1193],
  [0, 2, -2, -3, 1233, 1591],
  [90, 1, -1, -1, 796, 617],
  [90, 1.5, -2, -2, 1193, 925],
  [90, 2, -3, -3, 1591, 1233],
] as const) {
  test(`negative image coordinates match Poppler (rotation=${rotation}, zoom=${zoom})`, async () => {
    const doc = PdfDocument.create(), page = doc.addPage([612, 792]);
    page.setRotation(rotation);
    page.setRawContentStream("q 616.5601044 0 0 795.6000061 -2.1599884 -1.9199982 cm BI /W 1 /H 1 /CS /RGB /BPC 8 /F /AHx ID ff0000> EI Q");
    const args = ["-xml", ...(zoom === 1.5 ? [] : ["-zoom", String(zoom)]), "input.pdf", "report.xml"];
    for (const { html } of await outputs(doc.save(), args, "report.xml")) {
      assert.ok(html.includes(`<image top="${top}" left="${left}" width="${width}" height="${height}"`), html);
    }
  });
}

for (const [rotation, left, top, width, height] of [[0, 20, 60, 80, 30], [90, 10, 20, 30, 80], [180, 100, 10, 80, 30], [270, 60, 100, 30, 80]] as const) {
  test(`image coordinates respect page origin and rotation ${rotation}`, async () => {
    const doc = PdfDocument.create(), page = doc.addPage([200, 100]);
    dictSet(page.pageDict, "MediaBox", cosArray([10, 20, 210, 120].map(n => cosNumber(n))));
    page.setCropBox(20, 25, 180, 95);
    page.setRotation(rotation);
    page.drawImage(doc.embedRgbImage(2, 3, new Uint8Array(18)), { x: 30, y: 30, width: 80, height: 30 });
    for (const { html: markup } of await outputs(doc.save(), ["-xml", "-zoom", "1", "input.pdf", "report.xml"], "report.xml")) {
      assert.ok(markup.includes(`<image top="${top}" left="${left}" width="${width}" height="${height}"`), markup);
    }
  });
}

for (const [matrix, bounds, corners] of [
  ["80 20 10 30 40 50", [40, 100, 90, 50], [[50, 120], [130, 100], [40, 150], [120, 130]]],
  ["-80 0 0 30 120 50", [40, 120, 80, 30], [[120, 120], [40, 120], [120, 150], [40, 150]]],
] as const) test(`positioned HTML preserves image orientation for ${matrix}`, async () => {
  const doc = PdfDocument.create(), page = doc.addPage([200, 200]);
  page.setRawContentStream(`q ${matrix} cm BI /W 1 /H 1 /CS /RGB /BPC 8 /F /AHx ID ff0000> EI Q`);
  for (const { html: markup, background } of await outputs(doc.save(), ["-s", "-noframes", "-zoom", "1", "input.pdf", "report.html"], "report.html")) {
    assert.ok(background, markup);
    assert.equal(markup.split("<img ").length, 2);
    const [left, top, width, height] = bounds;
    const pixel = (x: number, y: number) => [...background.data.slice((y * background.width + x) * 4, (y * background.width + x) * 4 + 3)];
    assert.deepEqual(pixel(Math.round(left + width / 2), Math.round(top + height / 2)), [255, 0, 0]);
    assert.deepEqual(pixel(left - 2, top - 2), [255, 255, 255]);
    // Sample just inside each transformed corner, avoiding antialiased edges.
    for (const [x, y] of corners) assert.deepEqual(pixel(Math.round(x * 0.9 + (left + width / 2) * 0.1), Math.round(y * 0.9 + (top + height / 2) * 0.1)), [255, 0, 0]);
  }
});
