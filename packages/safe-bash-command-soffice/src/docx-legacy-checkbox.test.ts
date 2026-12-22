import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {readZipArchiveEntries} from "@poe-code/office-package/zip-sync";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createStoredZipArchive, createSofficeCommand, runSofficeCli, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/docx-legacy-checkbox/reference.json" with {type: "json"};

const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
async function convert(input: Uint8Array, route: "command" | "file" | "bytes", enabled?: boolean) {
  const args = ["--headless", "--convert-to", enabled === undefined ? "pdf" : `pdf:writer_pdf_Export:${JSON.stringify({ExportFormFields: {type: "boolean", value: String(enabled)}})}`, "/input.docx"];
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  const scratch = new Set<unknown>();
  const backing = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);}
  };
  let diagnostic = "";
  const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}};
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = route === "bytes" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: backing, stdout, stderr})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs: backing,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : diagnostic);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.equal(scratch.size, 0);
    if (route !== "bytes") assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
    return PdfDocument.load(route === "bytes" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
  } finally {await fs.destroy();}
}


for (const sample of reference.cases) it(`paints recorded legacy field ${sample.id}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-legacy-checkbox/${sample.id}.docx`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.sha256);
  const pdf = await convert(input, "command");
  assert.deepEqual(pdf.getFormFields(), []);
  const display = pdf.getPage(0).evaluateDisplayList();
  assert.equal(display.paths.length, sample.paths.length);
  for (const [index, path] of display.paths.entries()) {
    const expected = sample.paths[index]!;
    assert.equal(path.strokeWidth, 0.1);
    assert.deepEqual(path.strokeColor, {r: 0, g: 0, b: 0});
    const points = path.segments.flatMap(segment => segment.kind === "rect" ? [[segment.x, 792 - segment.y], [segment.x + segment.width, 792 - segment.y - segment.height]] : "x" in segment ? [[segment.x, 792 - segment.y]] : []);
    const bounds = [Math.min(...points.map(p => p[0]!)), Math.min(...points.map(p => p[1]!)), Math.max(...points.map(p => p[0]!)), Math.max(...points.map(p => p[1]!))];
    bounds.forEach((value, i) => assert.ok(Math.abs(value - expected.rect[i]!) < 0.15, `path ${index} bound ${i}: ${value} vs ${expected.rect[i]}`));
    if (index > 0) {
      assert.equal(points.length, 2);
      assert.ok(points[0]![0] !== points[1]![0] && points[0]![1] !== points[1]![1], "checked mark has two diagonals");
    }
  }
  const glyphs = display.glyphs;
  const after = glyphs.find(glyph => glyph.unicode === "A")!;
  assert.ok(Math.abs(after.matrix[4] - sample.after[0]!) < 0.15, `After x ${after.matrix[4]}`);
  assert.ok(Math.abs(792 - after.baselineY - sample.after[1]!) < 0.15);
  assert.ok(pdf.extractText().includes("Unchanged ordinary text."));
});

for (const route of ["file", "bytes"] as const) it(`paints legacy checkboxes through ${route}`, async () => {
  const input = new Uint8Array(readFileSync(new URL("./fixtures/docx-legacy-checkbox/checkbox-on.docx", import.meta.url)));
  const pdf = await convert(input, route);
  assert.equal(pdf.getPage(0).evaluateDisplayList().paths.length, 3);
  assert.deepEqual(pdf.getFormFields(), []);
});

it("paints identical legacy fields for default, enabled and disabled form export", async () => {
  for (const id of ["checkbox-on", "checkbox-off"]) {
    const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-legacy-checkbox/${id}.docx`, import.meta.url)));
    const ordinary = await convert(input, "command");
    for (const enabled of [true, false]) {
      const pdf = await convert(input, "command", enabled);
      assert.deepEqual(pdf.getFormFields(), []);
      assert.deepEqual(pdf.getPage(0).evaluateDisplayList(), ordinary.getPage(0).evaluateDisplayList());
    }
  }
});

for (const failure of ["storage failure", "cancel storage", "cancel publication"] as const)
it(`preserves checkbox source, destination and scratch cleanup on ${failure}`, async t => {
  const input = new Uint8Array(readFileSync(new URL("./fixtures/docx-legacy-checkbox/checkbox-on.docx", import.meta.url)));
  const previous = new TextEncoder().encode("previous PDF"), fs = createMemoryFuseFileSystem();
  const controller = new AbortController(), reason = new Error(failure), scratch = new Set<unknown>();
  const write = PagedStorage.prototype.write;
  let reached = false, diagnostic = "";
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    if (decode(bytes).includes("0 G\n0.1 w\n")) {
      reached = true;
      if (failure === "storage failure") throw reason;
      if (failure === "cancel storage") controller.abort(reason);
    }
    return write.call(this, position, bytes);
  });
  const backing = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);},
    async publish(...args: Parameters<NonNullable<typeof fs.publish>>) {if (failure === "cancel publication") controller.abort(reason); return fs.publish!(...args);}
  };
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const pending = createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs: backing,
      ...createCommandArguments(["--convert-to", 'pdf:writer_pdf_Export:{"ExportFormFields":{"type":"boolean","value":"true"}}', "/input.docx"]),
      signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}});
    if (failure === "storage failure") {
      assert.equal((await pending).exitCode, 1);
      assert.ok(diagnostic.includes(failure), diagnostic);
    } else await assert.rejects(async () => await pending, error => error === reason);
    assert.ok(reached);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.equal((await readFuseDirectory(fs, "/")).length, 2);
  } finally {await fs.destroy();}
});

it("preserves shaped surrounding text when the checkbox state changes", async () => {
  const outputs = [];
  for (const state of ["on", "off"]) {
    const entries = readZipArchiveEntries(new Uint8Array(readFileSync(new URL(`./fixtures/docx-legacy-checkbox/checkbox-${state}.docx`, import.meta.url))));
    entries.set("word/document.xml", new TextEncoder().encode(decode(entries.get("word/document.xml")!).replace("Before ", "שלום ")));
    const pdf = await convert(createStoredZipArchive(Object.fromEntries(entries)), "command");
    const display = pdf.getPage(0).evaluateDisplayList();
    assert.equal(display.paths.length, state === "on" ? 3 : 1);
    assert.ok(display.glyphs.some(glyph => glyph.unicode === "ש"));
    assert.deepEqual(pdf.getFormFields(), []);
    outputs.push(display);
  }
  assert.deepEqual(outputs[0]!.glyphs, outputs[1]!.glyphs);
  assert.deepEqual(outputs[0]!.paths[0], outputs[1]!.paths[0]);
});
