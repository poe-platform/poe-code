import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { decodePng, PdfDocument, renderDisplayListToBitmap } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftohtmlCommand, runPdftohtmlCli, runPdftohtmlCliSync } from "./index.js";

for (const control of ["original", "normalized", "line", "empty"]) test(`Type3 HTML backgrounds exclude glyph paint: ${control}`, async () => {
  const original = new Uint8Array(await readFile(new URL("./fixtures/type3-handwriting.pdf", import.meta.url)));
  const doc = PdfDocument.load(original), page = doc.getPage(0);
  if (control === "line" || control === "empty") {
    let content = new TextDecoder().decode(page.getRawContentStream());
    if (control === "empty") content = content.replace("<0102030405060708000a0b0c0d0e0f>", "<>");
    page.setRawContentStream(content + "q 1 0 0 RG 1 w 10 8 m 180 8 l S Q");
  }
  const input = control === "original" ? original : doc.save();
  const before = input.slice();
  const args = ["-c", "-s", "-noframes", "input.pdf", "result.html"];
  const results: Map<string, Uint8Array>[] = [];
  for (const run of [runPdftohtmlCliSync, runPdftohtmlCli]) {
    const files = new Map([["input.pdf", input]]);
    assert.deepEqual(await run(args, files), { exitCode: 0, stdout: "", stderr: "" });
    results.push(files);
  }
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/input.pdf", input);
  const carrier = createCommandArguments(args);
  const result = await createPdftohtmlCommand().execute({
    command: "pdftohtml", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
    stdin: (async function* () {})(), signal: new AbortController().signal,
    stdout: { async write() {} }, stderr: { async write(bytes: Uint8Array) { assert.fail(new TextDecoder().decode(bytes)); } },
  });
  assert.equal(result.exitCode, 0);
  assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
  const retained = new Map<string, Uint8Array>();
  for (const name of ["input.pdf", "result.html", "result001.png"]) retained.set(name, await readFuseFile(fs, "/" + name));
  results.push(retained);
  for (const files of results) {
    assert.deepEqual(files.get("input.pdf"), before);
    for (const name of ["result.html", "result001.png"]) assert.deepEqual(files.get(name), results[0]!.get(name));
    const html = new TextDecoder().decode(files.get("result.html"));
    assert.equal(html.split("XLMMXXMLaH,Pmu").length - 1, control === "empty" ? 0 : 1);
    const bitmap = decodePng(files.get("result001.png")!);
    assert.equal(bitmap.width, 300); assert.equal(bitmap.height, 75);
    // White background plus, in the controls, a red line. Black glyph paths
    // would lower the red channel, so this checks every pixel for their absence.
    for (let i = 0; i < bitmap.data.length; i += 4) assert.equal(bitmap.data[i], 255);
    assert.equal(bitmap.data.some((value, i) => i % 4 === 1 && value < 255), control === "line" || control === "empty");
  }
  if (control !== "empty") {
    const bitmap = renderDisplayListToBitmap(PdfDocument.load(input).getPage(0).getDisplayList(), { scale: 1.5 });
    assert.ok(bitmap.data.some((value, i) => i % 4 === 0 && value < 200), "ordinary raster still paints the handwritten letters");
  }
});
