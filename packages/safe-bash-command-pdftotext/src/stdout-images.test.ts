import { mkdirFusePath, readFuseDirectory, readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { decodePng, PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftohtmlCommand, runPdftohtmlCli, runPdftohtmlCliSync } from "./index.js";

async function runRetained(args: string[], files: Map<string, Uint8Array>, fs = createMemoryFuseFileSystem()) {
  await mkdirFusePath(fs, "/out", { recursive: true });
  for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
  const carrier = createCommandArguments(args); let stdout = "", stderr = "";
  const result = await createPdftohtmlCommand().execute({ command: "pdftohtml", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
    stdin: (async function* () {})(), signal: new AbortController().signal,
    stdout: { async write(bytes: Uint8Array) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } } });
  for (const directory of ["/", "/out/"]) for (const entry of await readFuseDirectory(fs, directory)) {
    if (entry.type === "file") files.set(directory + new TextDecoder().decode(entry.name), await readFuseFile(fs, directory + new TextDecoder().decode(entry.name)));
  }
  assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
  return { ...result, stdout, stderr, fs };
}

for (const run of [runRetained, runPdftohtmlCli, runPdftohtmlCliSync]) {
  test(`data URLs preserve the full encoded image across transfer boundaries (${run.name})`, async () => {
    const doc = PdfDocument.create(), page = doc.addPage([160, 160]);
    let seed = 12345;
    const pixels = Uint8Array.from({ length: 151 * 149 * 3 }, () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed >>> 24;
    });
    page.drawImage(doc.embedRgbImage(151, 149, pixels), { x: 0, y: 0, width: 151, height: 149 });
    const input = doc.save();
    for (const flags of [[], ["-xml"]]) {
      const files = new Map([["/input.pdf", input]]);
      const args = [...flags, "-stdout", "/input.pdf", "/out/result.html"];
      const sidecar = await run(args, files);
      assert.equal(sidecar.exitCode, 0, sidecar.stderr);
      const image = [...files].find(([name]) => name.endsWith(".png"))![1];
      assert.ok(image.length > 65536);
      const inlineFiles = new Map([["/input.pdf", input]]);
      const inline = await run(["-dataurls", ...args], inlineFiles);
      assert.equal(inline.exitCode, 0, inline.stderr);
      assert.ok(inline.stdout.includes(`src="data:image/png;base64,${Buffer.from(image).toString("base64")}"`));
      assert.equal(inlineFiles.size, 1);
    }
  });

  test(`stdout publishes real PDF backgrounds (${run.name})`, async () => {
    for (const vector of [false, true]) {
      const input = new Uint8Array(await readFile(new URL(`./fixtures/pdfium-empty-xref${vector ? "-vector" : ""}.pdf`, import.meta.url)));
      for (const output of [[], ["/out/result.html"], ["/out/result"]]) {
        const files = new Map([["/input.pdf", input.slice()]]);
        const result = await run(["-s", "-stdout", "/input.pdf", ...output], files);
        assert.equal(result.exitCode, 0, result.stderr); assert.equal(result.stderr, "");
        assert.ok(result.stdout.startsWith("<!DOCTYPE html>"));
        assert.ok(result.stdout.endsWith("</html>\n"));
        const base = output.length ? "/out/result" : "/input";
        assert.ok(result.stdout.includes(`src="${output.length ? "result" : "input"}001.png"`));
        const image = files.get(base + "001.png"); assert.ok(image, "referenced background must be published");
        const bitmap = decodePng(image);
        assert.equal(bitmap.width, 300); assert.equal(bitmap.height, 300);
        const pixel = (60 * bitmap.width + 60) * 4;
        assert.deepEqual([...bitmap.data.slice(pixel, pixel + 4)], vector ? [255, 0, 0, 255] : [255, 255, 255, 255]);
        assert.deepEqual(files.get("/input.pdf"), input);
        assert.equal(files.size, 2, "stdout does not create an HTML file");
      }
    }
  });

  test(`stdout image controls and page selection (${run.name})`, async () => {
    const doc = PdfDocument.create(); doc.addPage([20, 30]);
    doc.addPage([20, 30]).drawImage(doc.embedRgbImage(1, 1, new Uint8Array([255, 0, 0])), { x: 2, y: 3, width: 4, height: 5 });
    const input = doc.save();
    for (const mode of [["-s"], [], ["-xml"]]) for (const control of [[], ["-i"], ["-dataurls"]]) {
      const files = new Map([["/input.pdf", input.slice()]]);
      const result = await run([...mode, "-stdout", "-f", "2", "-l", "2", ...control, "/input.pdf", "/out/result.html"], files);
      assert.equal(result.exitCode, 0, result.stderr); assert.equal(result.stderr, "");
      assert.deepEqual(files.get("/input.pdf"), input);
      if (control.includes("-i")) { assert.ok(!result.stdout.includes('src="')); assert.equal(files.size, 1); }
      else if (control.includes("-dataurls")) { assert.ok(result.stdout.includes('src="data:image/png;base64,')); assert.equal(files.size, 1); }
      else {
        const name = mode.includes("-s") ? "result002.png" : mode.includes("-xml") ? "result.html-2_1.png" : "result-2_1.png";
        assert.ok(result.stdout.includes(`src="${name}"`));
        const image = files.get("/out/" + name); assert.ok(image);
        assert.ok(decodePng(image).width > 0); assert.equal(files.size, 2);
      }
    }
    const files = new Map([["/input.pdf", input.slice()]]);
    const result = await run(["-s", "-stdout", "-f", "3", "/input.pdf"], files);
    assert.equal(result.exitCode, 99); assert.equal(result.stdout, "");
    assert.equal(result.stderr, "Command Line Error: Wrong page range given: the first page (3) can not be after the last page (2).\n");
    assert.equal(files.size, 1); assert.deepEqual(files.get("/input.pdf"), input);
  });
}

for (const raster of [false, true]) for (const mode of [[], ["-s"], ["-xml"]]) {
  test(`stdout retains text when image directory is missing: raster=${raster}, mode=${mode}`, async () => {
    const doc = PdfDocument.create(), page = doc.addPage([100, 100]);
    page.drawText("Hello, world!", { x: 5, y: 70, size: 10 });
    page.drawText("Goodbye, world!", { x: 5, y: 50, size: 10 });
    if (raster) page.drawImage(doc.embedRgbImage(1, 1, new Uint8Array([255, 0, 0])), { x: 5, y: 10, width: 10, height: 10 });
    const input = doc.save();
    for (const control of [[], ["-i"], ["-dataurls"]]) {
      const files = new Map([["/input.pdf", input.slice()]]);
      const result = await runRetained([...mode, "-stdout", ...control, "/input.pdf", "/missing/named.html"], files);
      assert.equal(result.exitCode, 0);
      assert.ok(result.stdout.includes("Hello, world!"));
      assert.ok(result.stdout.includes("Goodbye, world!"));
      assert.ok(result.stdout.endsWith(mode.includes("-xml") ? "</pdf2xml>\n" : "</html>\n"));
      const hasImage = raster || mode.includes("-s");
      const imageName = mode.includes("-s") ? "named001.png" : mode.includes("-xml") ? "named.html-1_1.png" : "named-1_1.png";
      assert.equal(result.stderr, hasImage && !control.length ? `I/O Error: Couldn't open html file '/missing/${imageName}'\n` : "");
      assert.equal(result.stdout.includes('src="'), hasImage && control.includes("-dataurls"));
      await assert.rejects(statFusePath(result.fs, "/missing"), { code: "ENOENT" });
      assert.deepEqual(files.get("/input.pdf"), input);
      assert.equal(files.size, 1);
    }
  });
}

for (const mode of [[], ["-s"], ["-xml"]]) test(`stdout keeps successful images after a failed image: ${mode}`, async () => {
  const doc = PdfDocument.create();
  const image = doc.embedRgbImage(1, 1, new Uint8Array([255, 0, 0]));
  for (let i = 0; i < 2; i++) {
    const page = doc.addPage([20, 30]);
    page.drawText(`Page ${i + 1}`, { x: 1, y: 20, size: 3 });
    page.drawImage(image, { x: 2, y: 3, width: 4, height: 5 });
  }
  const fs = createMemoryFuseFileSystem();
  const first = mode.includes("-s") ? "result001.png" : mode.includes("-xml") ? "result.html-1_1.png" : "result-1_1.png";
  const second = mode.includes("-s") ? "result002.png" : mode.includes("-xml") ? "result.html-2_1.png" : "result-2_1.png";
  await mkdirFusePath(fs, `/out/${first}`, { recursive: true });
  const input = doc.save(), files = new Map([["/input.pdf", input.slice()]]);
  const result = await runRetained([...mode, "-stdout", "/input.pdf", "/out/result.html"], files, fs);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, `I/O Error: Couldn't open html file '/out/${first}'\n`);
  assert.ok(!result.stdout.includes(`src="${first}"`));
  assert.ok(result.stdout.includes(`src="${second}"`));
  assert.ok(result.stdout.includes("Page 1")); assert.ok(result.stdout.includes("Page 2"));
  assert.ok(decodePng(files.get(`/out/${second}`)!).width > 0);
  assert.equal((await statFusePath(fs, `/out/${first}`)).type, "directory");
  assert.deepEqual(files.get("/input.pdf"), input);
});
