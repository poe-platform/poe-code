import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import references from "./fixtures/docx-border-wrap-space/wasm.json" with {type: "json"};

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

for (const route of ["command", "sync"] as const)
for (const [padding, scale, spacing] of [[0, 100, 0], [3, 50, 0], [6, 150, 20], [3, 100, -20]] as const)
it(`fits padded and transformed spaces (${padding}, ${scale}%, ${spacing}tw; ${route})`, async () => {
  const clearance = padding + 0.5, tracking = spacing / 20 * 0.996;
  // Arial 12pt: four H glyphs and one interior blank occupy 37.992pt.
  const fitWidth = 2 * clearance + 41.328 * scale / 100 + 5 * tracking;
  const document = (width: number) => createStoredZipArchive({"word/document.xml": new TextEncoder().encode(
    `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/><w:w w:val="${scale}"/><w:spacing w:val="${spacing}"/><w:bdr w:val="single" w:sz="4" w:space="${padding}" w:color="0000FF"/></w:rPr><w:t>HH HH HH HH HH</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="${Math.round((144 + width) * 20)}" w:h="15840"/><w:pgMar w:left="1440" w:right="1440" w:top="1440" w:bottom="1440"/></w:sectPr></w:body></w:document>`)});
  const tight = await convert(document(fitWidth - 0.2), route), roomy = await convert(document(fitWidth + 0.2), route);
  assert.deepEqual(tight.glyphs, roomy.glyphs, "fitting the wrap blank changes no glyph or baseline");
  const right = (page: typeof tight) => Math.max(...page.paths[0]!.segments.flatMap(s => "x" in s ? [s.x] : []));
  assert.ok(Math.abs(right(roomy) - right(tight) - (3.336 * scale / 100 + tracking)) < 0.01,
    `only the fitted blank extends the border: ${right(roomy) - right(tight)}`);
  assert.ok(right(roomy) <= 72 + fitWidth + 0.2, "right clearance fits the frame");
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

for (const route of ["command", "sync"] as const)
it(`retains only fitting authored spaces from a wrap gap (${route})`, async () => {
  const document = (gap: string) => createStoredZipArchive({"word/document.xml": new TextEncoder().encode(
    `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/><w:bdr w:val="single" w:sz="4" w:space="3" w:color="0000FF"/></w:rPr><w:t xml:space="preserve">HH HH${gap}HH</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="3860" w:h="15840"/><w:pgMar w:left="1440" w:right="1440" w:top="1440" w:bottom="1440"/></w:sectPr></w:body></w:document>`)});
  const one = await convert(document(" "), route), three = await convert(document("   "), route);
  assert.deepEqual(
    three.glyphs.filter(g => g.unicode !== " ").map(({textShow: _textShow, ...glyph}) => glyph),
    one.glyphs.filter(g => g.unicode !== " ").map(({textShow: _textShow, ...glyph}) => glyph),
    "wrap spaces do not move visible glyphs"
  );
  assert.equal(one.glyphs.length, three.glyphs.length + 1, "only the whole fitting gap emits text");
  assert.deepEqual(three.paths, one.paths, "exactly one of the three authored spaces fits");
});
