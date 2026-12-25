import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import references from "./fixtures/docx-border-wrap-space/wasm.json" with {type: "json"};

import gaps from "./fixtures/docx-border-wrap-space/wrap-gaps.json" with {type: "json"};

type Route = "command" | "file" | "async" | "sync";
async function convert(input: Uint8Array, route: Route) {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({fs, cwd: "/", signal: new AbortController().signal, command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(files.get("/input.docx"), original);
    const pdf = PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList();
  } finally {await fs.destroy();}
}

// Recorded LibreOffice WASM 24.8.8, converter 2.7.2, core
// d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1; no reference runtime in tests.
for (const route of ["command", "sync"] as const)
for (const reference of references)
it(`fits wrapped border spaces: ${reference.name} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-border-wrap-space/${reference.name}.docx`, import.meta.url)));
  const display = await convert(input, route);
  const glyphs = display.glyphs.filter(g => g.unicode.trim());
  assert.equal(glyphs.map(g => g.unicode).join(""), reference.glyphs.map(g => g.char).join(""));
  glyphs.forEach((glyph, index) => {
    const expected = reference.glyphs[index]!;
    assert.ok(Math.abs(glyph.matrix[4] - expected.x) < 0.3, `glyph ${index} x: ${glyph.matrix[4]} vs ${expected.x}`);
    assert.ok(Math.abs(792 - glyph.baselineY - expected.y) < 0.1, `glyph ${index} baseline`);
    assert.equal(glyph.fontSize, expected.size);
  });
  const borders = display.paths.filter(path => path.strokeColor?.b === 1 && path.strokeColor.r === 0 && path.strokeColor.g === 0);
  assert.equal(borders.length, reference.edges.length);
  borders.forEach((path, index) => {
    assert.equal(path.strokeWidth, 0.5);
    assert.deepEqual(path.dashArray ?? [], reference.name.includes("-dotted-") ? [0.5, 1] : []);
    assert.equal(path.dashPhase ?? 0, 0);
    assert.equal(path.lineCap ?? 0, 0);
    const points = path.segments.flatMap(s => "x" in s ? [s.x, 792 - s.y] : []);
    const expected = reference.edges[index]!;
    assert.equal(points.length, expected.length);
    points.forEach((value, axis) => assert.ok(Math.abs(value - expected[axis]!) <= 0.100001,
      `border ${index} coordinate ${axis}: ${value} vs ${expected[axis]}`));
  });
});

// Independent WASM measurements cover padding, horizontal scaling, tracking,
// and whole one/three-space gaps. Existing blank extraction remains separate
// from the visible glyph and border contract.
for (const route of ["command", "sync", "file", "async"] as const)
for (const reference of gaps.filter(gap => route === "command" || route === "sync" || gap.name === "gap-3"))
it(`matches recorded wrap-gap geometry: ${reference.name} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-border-wrap-space/${reference.name}.docx`, import.meta.url)));
  const display = await convert(input, route);
  const glyphs = display.glyphs.filter(g => g.unicode.trim());
  assert.equal(glyphs.map(g => g.unicode).join(""), reference.glyphs.map(g => g.char).join(""));
  glyphs.forEach((glyph, index) => {
    const expected = reference.glyphs[index]!;
    assert.ok(Math.abs(glyph.matrix[4] - expected.x) < 0.1, `visible glyph ${index} x`);
    assert.ok(Math.abs(792 - glyph.baselineY - expected.y) < 0.1, `visible glyph ${index} baseline`);
  });
  const blanks = display.glyphs.filter(g => g.unicode === " ");
  const expectedBlanks = reference.blanks.command;
  assert.equal(blanks.length, expectedBlanks.length, "both renderers retain the recorded wrap spaces");
  blanks.forEach((glyph, index) => {
    assert.ok(Math.abs(glyph.matrix[4] - expectedBlanks[index]![0]!) < 0.01, `blank ${index} x: ${glyph.matrix[4]} vs ${expectedBlanks[index]![0]}`);
    assert.ok(Math.abs(792 - glyph.baselineY - expectedBlanks[index]![1]!) < 0.01, `blank ${index} baseline`);
  });
  const borders = display.paths.filter(path => path.strokeColor?.b === 1 && path.strokeColor.r === 0 && path.strokeColor.g === 0);
  assert.equal(borders.length, reference.edges.length);
  borders.forEach((path, index) => {
    assert.equal(path.strokeWidth, 0.5);
    const points = path.segments.flatMap(segment => "x" in segment ? [[segment.x, 792 - segment.y]] : []);
    const actual = [Math.min(...points.map(p => p[0]!)), Math.min(...points.map(p => p[1]!)), Math.max(...points.map(p => p[0]!)), Math.max(...points.map(p => p[1]!))];
    actual.forEach((value, axis) => assert.ok(Math.abs(value - reference.edges[index]![axis]!) <= 0.100001,
      `border ${index} coordinate ${axis}: ${value} vs ${reference.edges[index]![axis]}`));
  });
});

for (const kind of ["body", "endnote"] as const)
for (const failure of ["none", "input limit", "output limit", "cancellation", "storage"] as const)
it(`keeps ${kind} wrapped border conversion bounded and atomic (${failure})`, async t => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-border-wrap-space/border-wrap-space-${kind}-dotted-170.docx`, import.meta.url)));
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), previous = new TextEncoder().encode("existing PDF");
  let injected = false, largestRead = 0, largestWrite = 0, opened = 0;
  const scratch = new Set<unknown>(), read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "read", async function (this: PagedStorage, position: number, length: number) {
    largestRead = Math.max(largestRead, length); return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
    largestWrite = Math.max(largestWrite, bytes.length);
    if (new TextDecoder().decode(bytes).includes("0 0 1 RG")) {
      // Force spill storage even when this small fixture fits in the page cache.
      await this.prepare();
      injected = true;
      if (failure === "cancellation") controller.abort();
      if (failure === "storage") throw new Error("border storage failed");
    }
    return write.call(this, position, bytes);
  });
  const filesystem = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {
      const entry = await fs.createAnonymous!(...args); opened++; scratch.add(entry.fh); return entry;
    },
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);}
  };
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const operation = runSofficeFileCli(["--convert-to", "pdf", "/input.docx"], {
      filesystem, signal: controller.signal,
      limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 10} : {},
      stdout: {async write() {}}, stderr: {async write() {}}
    });
    if (failure === "cancellation") await assert.rejects(operation, {name: "AbortError"});
    else if (failure === "input limit" || failure === "output limit") await assert.rejects(operation, {message: failure === "input limit" ? "Input byte limit exceeded" : "Output byte limit exceeded"});
    else assert.equal((await operation).exitCode, failure === "none" ? 0 : 1);
    if (failure !== "input limit") {
      assert.ok(injected, "border paint was reached");
      if (failure === "none") assert.ok(opened > 0, "caller-owned anonymous storage used");
    }
    assert.equal(scratch.size, 0, "all temporary handles released");
    assert.ok(largestRead <= 16384, `read ${largestRead}`);
    assert.ok(largestWrite <= 16384, `write ${largestWrite}`);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    if (failure !== "none") assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally { await fs.destroy(); }
});
