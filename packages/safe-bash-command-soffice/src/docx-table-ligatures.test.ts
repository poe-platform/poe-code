import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import fontkit from "@pdf-lib/fontkit";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCliSync, createStoredZipArchive, readZipArchiveEntries} from "./index.js";
import reference from "./fixtures/docx-table-ligatures/reference.json" with {type: "json"};

async function convert(input: Uint8Array, sync: boolean) {
  const original = input.slice(), fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input]]);
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
    let stderr = "";
    const result = sync ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    return PdfDocument.load(sync ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
  } finally {await fs.destroy();}
}

for (const sync of [false, true])
it(`bounds long cell shaping and paint segments without dropping text (sync ${sync})`, async t => {
  const input = await readFile(new URL("./fixtures/docx-table-ligatures/table-Calibri-kern-off.docx", import.meta.url));
  const entries = readZipArchiveEntries(input), text = "office ".repeat(9400).trimEnd();
  const xml = new TextDecoder().decode(entries.get("word/document.xml")!)
    .replace("staff often left office fluff", text)
    .replace('<w:sz w:val="48"/>', `<w:sz w:val="2"/><w:w w:val="1"/><w:b/>${sync ? "" : "<w:i/>"}`);
  entries.set("word/document.xml", new TextEncoder().encode(xml));
  const read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  let reads = 0;
  t.mock.method(PagedStorage.prototype, "read", async function(this: PagedStorage, position: number, length: number) {
    assert.ok(length <= 16384); reads++;
    return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384); return write.call(this, position, bytes);
  });
  const create = fontkit.create;
  let largest = 0;
  t.mock.method(fontkit, "create", (...args: Parameters<typeof create>) => {
    const font = create(...args), layout = font.layout;
    t.mock.method(font, "layout", (...args: Parameters<typeof layout>) => {
      const bytes = new TextEncoder().encode(args[0]).length;
      largest = Math.max(largest, bytes); assert.ok(bytes <= 16384);
      return layout.apply(font, args);
    });
    return font;
  });
  const pdf = await convert(createStoredZipArchive(Object.fromEntries(entries)), sync);
  assert.equal(pdf.pageCount, 1);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  const actual = glyphs.map(g => g.unicode).join("");
  assert.equal(actual.length, text.length);
  assert.ok(actual === text, "complete authored text across bounded segments");
  assert.equal(glyphs.filter(g => g.unicode === "ffi").length, 9400);
  assert.ok(sync || reads > 0);
  assert.ok(largest > 4096 && largest <= 16384, `largest shaping window: ${largest}`);
});

// Actual LibreOffice WASM 24.8.8, Matbee 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0: optional table ligatures
// remain independent of pair kerning, tracking and selected-font coverage.
for (const sync of [false, true]) for (const expected of reference)
it(`preserves recorded table/body ligatures (${expected.id}, sync ${sync})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-table-ligatures/${expected.id}.docx`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), expected.sha256);
  const pdf = await convert(input, sync);
  assert.equal(pdf.pageCount, expected.pages);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  assert.deepEqual(glyphs.map(g => g.unicode), expected.glyphs.map(g => g.text));
  for (const [i, glyph] of glyphs.entries()) {
    const wanted = expected.glyphs[i]!;
    assert.equal(glyph.fontName.replace("-Regular", ""), wanted.font);
    assert.equal(glyph.fontSize, wanted.size);
    // Tracked body paint retains its existing recorded source positions;
    // its separate reference residual is not table ligature admission.
    const x = expected.baselineX?.[sync ? "sync" : "command"][i] ?? wanted.x;
    assert.ok(Math.abs(glyph.matrix[4] - x) < 0.0001, `glyph ${i} X ${glyph.matrix[4]} != ${x}`);
    assert.ok(Math.abs(792 - glyph.baselineY - wanted.y) < 0.0001, `glyph ${i} baseline`);
  }
});

for (const sync of [false, true])
it(`keeps table paint boundaries and tracking features independent (sync ${sync})`, async () => {
  const colored = (await convert(new Uint8Array(await readFile(new URL("./fixtures/docx-table-ligatures/split-color.docx", import.meta.url))), sync)).getPage(0).evaluateDisplayList().glyphs;
  // Preserve the shared shaper's genuine color boundary. The reference's
  // first-color ownership of a cross-color ffi is a separate qualification.
  assert.deepEqual(colored.map(g => g.unicode), ["o", "f", "fi", "c", "e"]);
  assert.ok(colored.slice(0, 2).every(g => g.color.r === 0 && g.color.g === 0 && g.color.b === 0));
  assert.ok(colored.slice(2).every(g => g.color.r === 1 && g.color.g === 0 && g.color.b === 0));
  const mixed = (await convert(new Uint8Array(await readFile(new URL("./fixtures/docx-table-ligatures/mixed-spacing.docx", import.meta.url))), sync)).getPage(0).evaluateDisplayList().glyphs;
  assert.deepEqual(mixed.map(g => g.unicode), ["o", "ffi", "c", "e", " ", ..."office ", "o", "ffi", "c", "e"]);
  assert.ok([...colored, ...mixed].every(g => g.fontName === "Carlito-Regular" && g.fontSize === 24 && Math.abs(792 - g.baselineY - 95.29998779296875) < 0.0001));
});

for (const failure of ["limit", "cancel"] as const)
it(`keeps ligature table output atomic on ${failure}`, async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/docx-table-ligatures/table-Calibri-kern-off.docx", import.meta.url)));
  const fs = createMemoryFuseFileSystem(), previous = new TextEncoder().encode("previous PDF"), controller = new AbortController();
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const publish = fs.publish!.bind(fs);
    if (failure === "cancel") fs.publish = async (...args) => {controller.abort(); return publish(...args);};
    await assert.rejects(async () => createSofficeCommand({limits: failure === "limit" ? {maxOutputBytes: 1} : {}}).execute({
      command: "soffice", cwd: "/", env: {}, fs, signal: controller.signal,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.docx"]), stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write() {}}
    }), failure === "cancel" ? {name: "AbortError"} : /limit/i);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  } finally {await fs.destroy();}
});
