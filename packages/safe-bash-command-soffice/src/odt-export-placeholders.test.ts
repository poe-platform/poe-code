import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/odt-placeholder-pdf/export.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/odt-placeholder-pdf/${name}.odt`, import.meta.url)));
async function convert(input: Uint8Array, route: "command" | "file" | "bytes" = "command", enabled?: boolean | string) {
  const args = ["--headless", "--convert-to", enabled === undefined ? "pdf" : `pdf:writer_pdf_Export:${JSON.stringify({ExportPlaceholders: {type: "boolean", value: enabled}})}`, "/input.odt"];
  if (route === "bytes") {
    const files = new Map([["/input.odt", input]]), original = input.slice();
    const result = await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.odt"), original);
    assert.deepEqual([...files.keys()].sort(), ["/input.odt", "/input.pdf"]);
    return PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList();
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    let diagnostic = "";
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList();
  } finally {await fs.destroy();}
}
for (const sample of reference.cases) it(`exports recorded placeholder paint (${sample.id}, ${sample.enabled})`, async () => {
  const input = fixture(sample.id), page = await convert(input, "command", String(sample.enabled));
  assert.equal(page.glyphs.map(g => g.unicode).join(""), sample.runs.map(r => r.text).join(""));
  const recorded = sample.runs.flatMap(run => [...run.text].map((text, i) => ({...run, text, x: run.origins[i]![0]!, y: run.origins[i]![1]!})));
  for (const [i, expected] of recorded.entries()) {
    const glyph = page.glyphs[i]!;
    assert.ok(Math.abs(glyph.matrix[4] - expected.x) < 0.025, `${expected.text} x: ${glyph.matrix[4]} vs ${expected.x}`);
    assert.ok(Math.abs(792 - glyph.baselineY - expected.y) < 0.025, `${expected.text} y`);
    assert.equal(glyph.fontSize, expected.size);
    assert.ok(glyph.fontName?.includes(expected.font), glyph.fontName);
    assert.deepEqual([glyph.color.r, glyph.color.g, glyph.color.b].map(v => Math.round(v * 255)), expected.color);
  }
  const hidden = await convert(input);
  const neighbors = (glyphs: typeof page.glyphs) => [...glyphs.slice(0, 7), ...glyphs.slice(-23)].map(g => ({text: g.unicode, matrix: g.matrix, font: g.fontName, size: g.fontSize, color: g.color}));
  assert.deepEqual(neighbors(page.glyphs), neighbors(hidden.glyphs));
  if (sample.enabled && sample.id !== "plain") {
    assert.equal(page.paths.length, 1);
    const underline = page.paths[0]!;
    assert.equal(underline.strokeWidth, 0.8);
    assert.deepEqual(underline.dashArray, [0.8]);
    assert.deepEqual(Object.values(underline.strokeColor!).map(v => Math.round(v * 255)), [0, 128, 128]);
    const [start, end] = underline.segments;
    assert.ok(start?.kind === "move" && end?.kind === "line");
    assert.ok(Math.abs(start.x - 122.4) < 0.001);
    assert.ok(Math.abs(start.y - 708.1) < 0.001);
    assert.ok(Math.abs(end.x - start.x - sample.runs[1]!.text.length * 7.2) < 0.001);
  } else assert.equal(page.paths.length, 0);
});

function document(body: string, family = "Courier New") {
  return createStoredZipArchive({"content.xml": encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"><office:automatic-styles><style:style style:name="Body" style:family="paragraph"><style:text-properties fo:font-family="${family}" fo:font-size="12pt"/></style:style><style:style style:name="Prompt" style:family="text"><style:text-properties fo:font-size="18pt" fo:font-weight="bold" fo:font-style="italic" fo:color="#3466A3" style:text-underline-style="solid" style:text-underline-type="single"/></style:style></office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`)});
}
for (const family of ["Courier New", "Arial", "Times New Roman"])
it(`shows inherited prompt font without moving neighboring glyphs (${family})`, async () => {
  const input = document('<text:p text:style-name="Body">Before <text:span text:style-name="Prompt"><text:placeholder text:placeholder-type="text">WiMé</text:placeholder></text:span> After</text:p><text:p text:style-name="Body">Second paragraph.</text:p>', family);
  const shown = await convert(input, "command", true), hidden = await convert(input, "command", false);
  const appearance = (glyphs: typeof shown.glyphs) => glyphs.map(g => ({text: g.unicode, matrix: g.matrix, color: g.color, size: g.fontSize, font: g.fontName}));
  assert.deepEqual(appearance([...shown.glyphs.slice(0, 7), ...shown.glyphs.slice(13)]), appearance(hidden.glyphs));
  assert.equal(shown.glyphs.slice(7, 13).map(g => g.unicode).join(""), "<WiMé>");
  for (const glyph of shown.glyphs.slice(7, 13)) {
    assert.equal(glyph.fontSize, 18);
    assert.ok(glyph.fontName?.includes("BoldItalic"), glyph.fontName);
    assert.deepEqual(glyph.color, {r: 0, g: 128 / 255, b: 128 / 255});
  }
});
it("paints adjacent, empty and long Unicode prompts with bounded storage writes", async t => {
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    return write.call(this, position, bytes);
  });
  const label = "NaMé ".repeat(400);
  const input = document(`<text:p text:style-name="Body">Before <text:placeholder text:placeholder-type="text">${label}</text:placeholder><text:placeholder text:placeholder-type="text"/><text:placeholder text:placeholder-type="text">TAIL</text:placeholder> After</text:p>`);
  const original = input.slice(), files = new Map([["/input.odt", input]]);
  const result = await runSofficeCli(["--convert-to", 'pdf:writer_pdf_Export:{"ExportPlaceholders":true}', "/input.odt"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/input.odt"), original);
  const pdf = PdfDocument.load(files.get("/input.pdf")!);
  const text = pdf.getPages().flatMap(page => page.evaluateDisplayList().glyphs).map(g => g.unicode).join("");
  assert.equal(text.split(" ").join(""), `Before<${label}><><TAIL>After`.split(" ").join(""));
});
it("preserves file and byte API parity for boolean option values", async () => {
  const input = fixture("text");
  for (const enabled of [true, false]) {
    const expected = await convert(input, "command", String(enabled));
    for (const route of ["file", "bytes"] as const) assert.deepEqual(await convert(input, route, enabled), expected);
  }
});
it("still rejects unrelated PDF properties without replacing output", async () => {
  const input = fixture("text"), previous = encode("previous PDF"), files = new Map([["/input.odt", input], ["/input.pdf", previous]]);
  const result = await runSofficeCli(["--convert-to", 'pdf:writer_pdf_Export:{"ExportPlaceholders":true,"UnknownOption":true}', "/input.odt"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("Unsupported PDF filter property: UnknownOption"), result.stderr);
  assert.deepEqual([...files], [["/input.odt", input], ["/input.pdf", previous]]);
});
for (const failure of ["input limit", "output limit", "storage failure", "cancel placeholder", "cancel publication"] as const)
it(`preserves placeholder source and destination on ${failure}`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = fixture("empty"), previous = encode("previous PDF"), reason = new Error(failure);
  const scratch = new Set<unknown>();
  let diagnostic = "", reached = false;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    if (new TextDecoder().decode(bytes).includes('"placeholder":true')) {
      reached = true;
      if (failure === "storage failure") throw reason;
      if (failure === "cancel placeholder") controller.abort(reason);
    }
    return write.call(this, position, bytes);
  });
  const filesystem = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {
      const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;
    },
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
      if (failure === "cancel publication") controller.abort(reason);
      return backing.publish!(...args);
    }
  };
  try {
    await writeFuseFile(backing, "/input.odt", input);
    await writeFuseFile(backing, "/input.pdf", previous);
    const pending = runSofficeFileCli(["--convert-to", 'pdf:writer_pdf_Export:{"ExportPlaceholders":{"type":"boolean","value":"true"}}', "/input.odt"], {filesystem, signal: controller.signal,
      limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {},
      stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}}});
    if (failure === "storage failure") {
      assert.equal((await pending).exitCode, 1);
      assert.ok(diagnostic.includes(failure), diagnostic);
    } else await assert.rejects(pending,
      error => failure === "input limit" || failure === "output limit" ? error instanceof Error && error.message.toLowerCase().includes("limit") : error === reason);
    if (failure === "storage failure" || failure === "cancel placeholder") assert.ok(reached);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(backing, "/input.pdf"), previous);
    assert.equal((await readFuseDirectory(backing, "/")).length, 2);
  } finally {await backing.destroy();}
});
