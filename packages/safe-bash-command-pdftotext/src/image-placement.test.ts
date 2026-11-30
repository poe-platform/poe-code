import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument, cosArray, cosNumber, dictSet } from "@poe-code/pdf-ast";
import { createMemoryFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftohtmlCommand, runPdftohtmlCli, runPdftohtmlCliSync } from "./index.js";

async function outputs(input: Uint8Array, args: string[], output: string) {
  const markup: string[] = [];
  for (const run of [runPdftohtmlCliSync, runPdftohtmlCli]) {
    const files = new Map([["input.pdf", input]]);
    const result = await run(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    markup.push(new TextDecoder().decode(files.get(output)));
  }
  const fs = createMemoryFileSystem();
  await fs.writeFile("/input.pdf", input);
  const argumentValues = createCommandArguments(args);
  let stderr = "";
  const result = await createPdftohtmlCommand().execute({
    command: "pdftohtml", args: argumentValues.args, argumentValues, cwd: "/", env: { TMPDIR: "/scratch" }, fs,
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 0, stderr);
  markup.push(new TextDecoder().decode(await fs.readFile("/" + output)));
  assert.deepEqual(await fs.readdir("/scratch"), []);
  return markup;
}

for (const mode of [["-xml"], ["-s", "-noframes"], ["-c", "-noframes"], ["-c"]]) {
  for (const zoom of [1.5, 3]) test(`image occurrences retain placement (${mode}, zoom=${zoom})`, async () => {
    const doc = PdfDocument.create(), page = doc.addPage([612, 792]);
    const image = doc.embedRgbImage(2, 3, new Uint8Array(18).fill(160));
    page.drawImage(image, { x: 146, y: 269.6, width: 320, height: 480 });
    page.drawImage(image, { x: 20, y: 30, width: 40, height: 60 });
    const args = [...mode, "-zoom", String(zoom), "input.pdf", "report.html"];
    const output = mode.length === 1 && mode[0] === "-c" ? "report-1.html" : "report.html";
    for (const markup of await outputs(doc.save(), args, output)) {
      for (const [index, left, top, width, height] of [[1, 146, 42.4, 320, 480], [2, 20, 702, 40, 60]]) {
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

for (const [rotation, left, top, width, height] of [[0, 20, 60, 80, 30], [90, 10, 20, 30, 80], [180, 100, 10, 80, 30], [270, 60, 100, 30, 80]] as const) {
  test(`image coordinates respect page origin and rotation ${rotation}`, async () => {
    const doc = PdfDocument.create(), page = doc.addPage([200, 100]);
    dictSet(page.pageDict, "MediaBox", cosArray([10, 20, 210, 120].map(n => cosNumber(n))));
    page.setCropBox(20, 25, 180, 95);
    page.setRotation(rotation);
    page.drawImage(doc.embedRgbImage(2, 3, new Uint8Array(18)), { x: 30, y: 30, width: 80, height: 30 });
    for (const markup of await outputs(doc.save(), ["-xml", "-zoom", "1", "input.pdf", "report.xml"], "report.xml")) {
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
  for (const markup of await outputs(doc.save(), ["-s", "-noframes", "-zoom", "1", "input.pdf", "report.html"], "report.html")) {
    const tag = markup.match(/<img[^>]*>/)?.[0];
    assert.ok(tag, markup);
    const [left, top, width, height] = bounds;
    assert.ok(tag.includes(`width="${width}" height="${height}"`), tag);
    assert.ok(tag.includes(`left:${left}px;top:${top}px;`), tag);
    const transform = tag.match(/transform:matrix\(([^)]+)\)/)?.[1];
    assert.ok(transform, tag);
    const [a, b, c, d, e, f] = transform.split(",").map(Number);
    const displayed = [[0, 0], [width, 0], [0, height], [width, height]].map(([x, y]) => [
      Math.round(left + a! * x! + c! * y! + e!), Math.round(top + b! * x! + d! * y! + f!),
    ]);
    assert.deepEqual(displayed, corners);
  }
});
