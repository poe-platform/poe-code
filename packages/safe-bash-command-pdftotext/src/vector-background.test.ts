import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { decodePng } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftohtmlCommand, runPdftohtmlCli, runPdftohtmlCliSync } from "./index.js";

for (const route of ["retained", "async", "sync"]) test(`complex HTML retains Acrobat vector underlines without raster text (${route})`, async () => {
  for (const control of [false, true]) {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/acrobat-word${control ? "-no-underlines" : ""}.pdf`, import.meta.url)));
    const args = ["-c", "-s", "-noframes", "-q", "-zoom", "1", "/input.pdf", "/output.html"];
    const files = new Map([["/input.pdf", input]]);
    let read: (path: string) => Promise<Uint8Array>;
    if (route === "retained") {
      const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/input.pdf", input);
      const carrier = createCommandArguments(args);
      const result = await createPdftohtmlCommand().execute({ command: "pdftohtml", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
        stdin: (async function* () {})(), signal: new AbortController().signal,
        stdout: { async write() {} }, stderr: { async write(bytes: Uint8Array) { assert.fail(new TextDecoder().decode(bytes)); } } });
      assert.equal(result.exitCode, 0); assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
      read = path => readFuseFile(fs, path);
    } else {
      const result = await (route === "async" ? runPdftohtmlCli : runPdftohtmlCliSync)(args, files);
      assert.equal(result.exitCode, 0, result.stderr);
      read = async path => { assert.ok(files.has(path), path); return files.get(path)!; };
    }
    const html = new TextDecoder().decode(await read("/output.html"));
    assert.ok(html.includes('src="output001.png"'), "page background referenced");
    assert.equal(html.split('<img ').length, 2);
    assert.ok(html.includes("Underline"));
    const bitmap = decodePng(await read("/output001.png"));
    assert.equal(bitmap.width, 612); assert.equal(bitmap.height, 792);
    const dark = (x: number, y: number) => bitmap.data[(y * bitmap.width + x) * 4]! < 200;
    for (const y of [128, 140, 165]) assert.equal(dark(100, y), !control, `underline at ${y}`);
    // The control contains all original text but no nontext graphics.
    if (control) assert.ok(bitmap.data.every(value => value === 255), "background must not duplicate selectable text");
  }
});

async function runRetained(args: string[], files: Map<string, Uint8Array>) {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/sub");
  for (const [name, bytes] of files) await writeFuseFile(fs, "/" + name, bytes);
  const carrier = createCommandArguments(args); let stdout = "", stderr = "";
  const result = await createPdftohtmlCommand().execute({ command: "pdftohtml", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
    stdin: (async function* () {})(), signal: new AbortController().signal,
    stdout: { async write(bytes: Uint8Array) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } } });
  for (const entry of await readFuseDirectory(fs, "/sub")) files.set("sub/" + new TextDecoder().decode(entry.name), await readFuseFile(fs, "/sub/" + new TextDecoder().decode(entry.name)));
  assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
  return { ...result, stdout, stderr };
}

for (const run of [runRetained, runPdftohtmlCli, runPdftohtmlCliSync]) test(`background controls and rotated selected pages (${run.name})`, async () => {
  const { PdfDocument } = await import("@poe-code/pdf-ast");
  const doc = PdfDocument.create(); doc.addPage([20, 30]);
  const page = doc.addPage([20, 30]); page.setRotation(90);
  page.drawImage(doc.embedRgbImage(1, 1, new Uint8Array([255, 0, 0])), { x: 2, y: 3, width: 4, height: 5 });
  const input = doc.save();
  for (const options of [[], ["-i"], ["-dataurls"], ["-fmt", "jpg"]]) {
    const files = new Map([["in.pdf", input]]);
    const result = await run(["-c", "-noframes", "-f", "2", "-l", "2", "-zoom", "2", ...options, "in.pdf", "sub/out.html"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const html = new TextDecoder().decode(files.get("sub/out.html"));
    assert.ok(!html.includes('id="page1-div"'));
    assert.ok(html.includes('id="page2-div"'));
    const image = files.get("sub/out002.png");
    if (options.includes("-i")) { assert.ok(!html.includes("<img")); assert.equal(files.size, 2); }
    else if (options.includes("-dataurls")) { assert.ok(html.includes("data:image/png;base64,")); assert.equal(files.size, 2); }
    else if (options.includes("jpg")) { assert.ok(html.includes('src="out002.jpg"')); assert.deepEqual([...files.get("sub/out002.jpg")!.slice(0, 2)], [255, 216]); }
    else {
      assert.ok(image); const bitmap = decodePng(image);
      assert.equal(bitmap.width, 60); assert.equal(bitmap.height, 40);
      assert.deepEqual([...bitmap.data.slice((8 * 60 + 10) * 4, (8 * 60 + 10) * 4 + 4)], [255, 0, 0, 255]);
      assert.equal(files.size, 3);
    }
  }
});
