import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { IntegerTable, PagedStorage } from "@poe-code/safe-fs/storage";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createLibreofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import reference from "./fixtures/docx-continuous-columns/reference.json" with {type: "json"};

const encoder = new TextEncoder();
async function convert(input: Uint8Array, route: "sync" | "bytes" | "file" | "soffice" | "libreoffice", success = true) {
  const original = input.slice(), previous = encoder.encode("existing PDF"), fs = createMemoryFuseFileSystem();
  const files = new Map([["/input.docx", input], ["/input.pdf", previous]]);
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
    let stderr = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "bytes" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await (route === "soffice" ? createSofficeCommand() : createLibreofficeCommand()).execute({command: route, cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, success ? 0 : 1, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
    const output = route === "sync" || route === "bytes" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf");
    if (!success) { assert.deepEqual(output, previous); return []; }
    const pdf = PdfDocument.load(output);
    return Array.from({length: pdf.pageCount}, (_, index) => pdf.getPage(index).evaluateDisplayList());
  } finally { await fs.destroy(); }
}
const near = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) <= 0.11, `${actual} != ${expected}`);

// Recorded line text and first-glyph positions from @matbee/libreoffice-converter 2.7.2 WASM PDFs.
for (const route of ["sync", "bytes"] as const) for (const [name, pages] of Object.entries(reference))
it(`matches recorded continuous column sections: ${name} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-continuous-columns/${name}.docx`, import.meta.url)));
  const actual = await convert(input, route);
  assert.equal(actual.length, pages.length);
  for (const [page, lines] of pages.entries()) {
    const glyphs = actual[page]!.glyphs;
    assert.equal(glyphs.map(g => g.unicode).join("").trimEnd(), lines.map(line => line.text.trimEnd()).join(""));
    assert.ok(glyphs.every(g => g.fontSize === 12 && g.fontName === "LiberationSans"));
    let offset = 0;
    for (const line of lines) {
      const run = glyphs.slice(offset, offset + line.text.trimEnd().length);
      near(run[0]!.matrix[4], line.x);
      for (const glyph of run) near(glyph.baselineY, line.y);
      offset += line.text.trimEnd().length;
    }
  }
});


const paragraph = (text: string, properties = "", before = "", lineHeight = 18) => `<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="${lineHeight * 20}" w:lineRule="exact"/>${properties}</w:pPr><w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/></w:rPr>${before}<w:t>${text}</w:t></w:r></w:p>`;
function document(sections: {count?: number | undefined; gap?: number; lines: string[]; type?: string; breaks?: boolean; separator?: boolean; lineHeights?: number[]}[], height = 792, settings = "") {
  return createStoredZipArchive({"word/settings.xml": encoder.encode(`<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:compat>${settings}</w:compat></w:settings>`), "word/document.xml": encoder.encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${sections.map((section, index) => {
    const properties = `<w:sectPr><w:type w:val="${section.type ?? "nextPage"}"/><w:pgSz w:w="12240" w:h="${height * 20}"/><w:pgMar w:top="360" w:bottom="360" w:left="1800" w:right="1800"/>${section.count === undefined ? "" : `<w:cols w:num="${section.count}" w:space="${(section.gap ?? 36) * 20}" w:sep="${section.separator ? 1 : 0}"/>`}</w:sectPr>`;
    return section.lines.map((text, line) => paragraph(text, index + 1 < sections.length && line + 1 === section.lines.length ? properties : "", section.breaks && line ? '<w:br w:type="column"/>' : "", section.lineHeights?.[line])).join("") + (index + 1 === sections.length ? properties : "");
  }).join("")}</w:body></w:document>`)});
}

for (const route of ["sync", "bytes"] as const) {
  for (const count of [undefined, 1]) it(`starts each continuous region below the deepest preceding column, then resets to ${count ?? "omitted"} columns (${route})`, async () => {
    const pages = await convert(document([
      {count: 2, gap: 18, lines: ['A1</w:t><w:br/><w:t>A2</w:t><w:br/><w:t>A3', "A4"], breaks: true, separator: true},
      {count: 3, gap: 45, lines: ["B1", "B2", "B3"], breaks: true, type: "continuous", separator: true},
      {count, lines: ["C1", "C2"], type: "continuous"}
    ]), route);
    assert.equal(pages.length, 1);
    const glyphs = pages[0]!.glyphs;
    assert.equal(glyphs.map(g => g.unicode).join(""), "A1A2A3A4B1B2B3C1C2");
    for (const [index, [x, y]] of [[90, 759.6], [90, 741.6], [90, 723.6], [315, 759.6], [90, 705.6], [249, 705.6], [408, 705.6], [90, 687.6], [90, 669.6]].entries()) {
      near(glyphs[index * 2]!.matrix[4], x!); near(glyphs[index * 2]!.baselineY, y!);
    }
    assert.equal(pages[0]!.paths.length, 3, "one separator in the first region, two in the second");
    for (const [index, [x, y, height]] of [[306, 720, 54], [226.5, 702, 18], [385.5, 702, 18]].entries()) {
      const rect = pages[0]!.paths[index]!.segments[0];
      assert.ok(rect?.kind === "rect");
      near(rect.x, x!); near(rect.y, y!); near(rect.height, height!);
    }
  });

  it(`preserves explicit column and page breaks after a continuous transition (${route})`, async () => {
    const pages = await convert(document([
      {count: 2, lines: ["A", "B"], breaks: true},
      {count: 2, lines: ["C", 'D</w:t><w:br w:type="page"/><w:t>E', "F"], breaks: true, type: "continuous"},
      {count: 3, lines: ["G", "H", "I"], breaks: true}
    ]), route);
    assert.deepEqual(pages.map(page => page.glyphs.map(g => g.unicode).join("")), ["ABCD", "EF", "GHI"]);
    assert.deepEqual(pages.map(page => page.glyphs.map(g => g.matrix[4])), [[90.1, 324.1, 90.1, 324.1], [90.1, 324.1], [90.1, 246.1, 402.1]]);
    for (const [index, baseline] of [759.6, 759.6, 741.6, 741.6].entries()) near(pages[0]!.glyphs[index]!.baselineY, baseline);
    for (const page of pages.slice(1)) for (const glyph of page.glyphs) near(glyph.baselineY, 759.6);
  });
}

for (const route of ["file", "soffice", "libreoffice"] as const) it(`converts continuous section columns through ${route}`, async () => {
  const name = "column-sections-next-continuous-2to3-g360-900";
  const pages = await convert(new Uint8Array(await readFile(new URL(`./fixtures/docx-continuous-columns/${name}.docx`, import.meta.url))), route);
  assert.equal(pages.length, 1);
  const glyphs = pages[0]!.glyphs, lines = reference[name][0]!;
  assert.equal(glyphs.map(g => g.unicode).join(""), lines.map(line => line.text).join(""));
  let offset = 0;
  for (const line of lines) { near(glyphs[offset]!.matrix[4], line.x); near(glyphs[offset]!.baselineY, line.y); offset += line.text.length; }
  await convert(document([{count: 2, lines: ["A"]}, {count: 3, lines: ["B"], type: "oddPage"}]), route, false);
});

for (const failure of ["none", "input limit", "output limit", "measurement cancellation", "cancellation", "storage", "publication"] as const)
it(`keeps continuous column sections bounded and atomic on ${failure}`, async t => {
  const input = document([{count: 2, lines: ["A1", "A2", "A3", "A4", "A5", "A6"], separator: true}, {count: 3, lines: ["B1", "B2", "B3"], breaks: true, type: "continuous"}]), backing = createMemoryFuseFileSystem(), controller = new AbortController();
  const previous = encoder.encode("existing PDF"), scratch = new Set<unknown>();
  let measured = false;
  const set = IntegerTable.prototype.set;
  t.mock.method(IntegerTable.prototype, "set", async function (this: IntegerTable, index: bigint, value: bigint) {
    if (value === 18_000_000n) {
      measured = true;
      if (failure === "measurement cancellation") controller.abort();
    }
    return set.call(this, index, value);
  });
  let painted = false, largestRead = 0, largestWrite = 0;
  const read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "read", async function (this: PagedStorage, position: number, length: number) {
    largestRead = Math.max(largestRead, length); return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
    largestWrite = Math.max(largestWrite, bytes.length);
    if (new TextDecoder().decode(bytes).includes("0.1 ")) {
      await this.prepare(); painted = true;
      if (failure === "cancellation") controller.abort();
      if (failure === "storage") throw new Error("separator storage failed");
    }
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {
      const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;
    },
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
      if (failure === "publication") controller.abort();
      return backing.publish!(...args);
    }
  };
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const limits = failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 10} : {};
    const operation = runSofficeFileCli(["--convert-to", "pdf", "/input.docx"], {filesystem: fs, signal: controller.signal, limits, stdout: {async write() {}}, stderr: {async write() {}}});
    if (failure === "measurement cancellation" || failure === "cancellation" || failure === "publication") await assert.rejects(operation, {name: "AbortError"});
    else if (failure === "input limit" || failure === "output limit") await assert.rejects(operation, {message: failure === "input limit" ? "Input byte limit exceeded" : "Output byte limit exceeded"});
    else assert.equal((await operation).exitCode, failure === "none" ? 0 : 1);
    if (failure !== "input limit") assert.ok(measured, "line measurement reached");
    if (failure !== "input limit" && failure !== "measurement cancellation") assert.ok(painted, "separator painting reached");
    assert.equal(scratch.size, 0); assert.ok(largestRead <= 16384); assert.ok(largestWrite <= 16384);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    if (failure !== "none") assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally { await backing.destroy(); }
});

for (const route of ["sync", "bytes"] as const)
for (const count of [1, 2, 3]) for (const length of [5, 6, 7])
for (const mode of ["default", "enabled", "disabled", "final"] as const)
it(`balances ${length} natural lines in ${count} columns (${mode}, ${route})`, async () => {
  const lines = Array.from({length}, (_, i) => `A${i + 1}`);
  const sections = [{count, gap: 18, lines}, ...(mode === "final" ? [] : [{count: 1, lines: ["B1"], type: "continuous"}])];
  const pages = await convert(document(sections, 792, mode === "enabled" ? '<w:noColumnBalance w:val="0"/>' : mode === "disabled" ? '<w:noColumnBalance/>' : ""), route);
  assert.equal(pages.length, 1);
  const glyphs = pages[0]!.glyphs;
  assert.equal(glyphs.map(g => g.unicode).join(""), lines.join("") + (mode === "final" ? "" : "B1"));
  const perColumn = mode === "disabled" || mode === "final" ? length : Math.ceil(length / count);
  for (let i = 0; i < length; i++) {
    near(glyphs[i * 2]!.matrix[4], 90 + Math.floor(i / perColumn) * (450 / count));
    near(glyphs[i * 2]!.baselineY, 759.6 - (i % perColumn) * 18);
  }
  if (mode !== "final") near(glyphs[length * 2]!.baselineY, 759.6 - perColumn * 18);
});

for (const route of ["sync", "bytes", "file", "soffice"] as const) {
  it(`balances measured line heights rather than paragraph counts (${route})`, async () => {
    const pages = await convert(document([{count: 2, gap: 18, lines: ["A1", "A2", "A3", "A4", "A5", "A6"], lineHeights: [54, 18, 18, 18, 18, 18]}, {count: 1, lines: ["B1"], type: "continuous"}]), route);
    assert.equal(pages.length, 1);
    const glyphs = pages[0]!.glyphs;
    assert.equal(glyphs.map(g => g.unicode).join(""), "A1A2A3A4A5A6B1");
    for (const [i, [x, y]] of [[90, 730.8], [90, 705.6], [315, 759.6], [315, 741.6], [315, 723.6], [315, 705.6], [90, 687.6]].entries()) {
      near(glyphs[i * 2]!.matrix[4], x!); near(glyphs[i * 2]!.baselineY, y!);
    }
  });
}
for (const route of ["sync", "bytes"] as const) it(`balances inside a wrapped paragraph (${route})`, async () => {
  const pages = await convert(document([{count: 2, gap: 18, lines: [Array(12).fill("abcdefghij").join(" "), "A1", "A2"]}, {count: 1, lines: ["B1"], type: "continuous"}]), route);
  assert.equal(pages.length, 1);
  const glyphs = pages[0]!.glyphs;
  const lines = new Map<string, string>();
  for (const glyph of glyphs) {
    const key = `${glyph.matrix[4] < 300 ? 90 : 315}:${glyph.baselineY.toFixed(1)}`;
    lines.set(key, (lines.get(key) ?? "") + glyph.unicode);
  }
  assert.deepEqual([...lines.keys()], ["90:759.6", "90:741.6", "90:723.6", "315:759.6", "315:741.6", "315:723.6", "90:705.6"]);
  assert.equal(lines.get("315:741.6"), "A1"); assert.equal(lines.get("315:723.6"), "A2");
  assert.equal(lines.get("90:705.6"), "B1");
});

for (const route of ["sync", "bytes"] as const) it(`balances a section that starts on a new page (${route})`, async () => {
  const pages = await convert(document([{count: 1, lines: ["A1"]}, {count: 2, gap: 18, lines: ["B1", "B2", "B3", "B4"]}, {count: 1, lines: ["C1"], type: "continuous"}]), route);
  assert.equal(pages.length, 2);
  const glyphs = pages[1]!.glyphs;
  assert.equal(glyphs.map(g => g.unicode).join(""), "B1B2B3B4C1");
  for (const [i, [x, y]] of [[90, 759.6], [90, 741.6], [315, 759.6], [315, 741.6], [90, 723.6]].entries()) {
    near(glyphs[i * 2]!.matrix[4], x!); near(glyphs[i * 2]!.baselineY, y!);
  }
});
