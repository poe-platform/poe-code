import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import recorded from "./fixtures/odt-manual-break-spaces/wasm.json" with {type: "json"};
import expanded from "./fixtures/odt-manual-break-spaces/expanded-wasm.json" with {type: "json"};

// Actual Matbee LibreOffice converter 2.7.2 WASM, LibreOfficeDev 24.8.8.0.0,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Original 144pt inputs;
// top-down glyph origins rounded to 0.001pt. Expanded records use actual PDF
// get_texttrace glyphs, including spaces, rather than inferred extraction gaps.
// No live reference runtime.
const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.odt"];
async function convert(input: Uint8Array, route: "command" | "sync") {
  const original = input.slice();
  let output: Uint8Array;
  if (route === "sync") {
    const files = new Map([["/input.odt", input]]);
    const result = runSofficeCliSync(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.odt"), original);
    output = files.get("/output/input.pdf")!;
  } else {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.odt", input);
      let stderr = "";
      const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""),
        stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
      output = await readFuseFile(fs, "/output/input.pdf");
    } finally {await fs.destroy();}
  }
  assert.deepEqual(input, original);
  const pdf = PdfDocument.load(output);
  assert.equal(pdf.pageCount, 1);
  return pdf.getPage(0).evaluateDisplayList();
}

for (const route of ["command", "sync"] as const)
for (const sample of [...recorded, ...expanded])
it(`preserves recorded spaces after ODT manual breaks: ${sample.file} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-manual-break-spaces/${sample.file}`, import.meta.url)));
  const page = await convert(input, route);
  assert.equal(page.glyphs.map(glyph => glyph.unicode).join(""), sample.glyphs.map(glyph => glyph.text).join(""));
  const colors = expanded.find(record => record.file === sample.file)?.glyphs;
  for (const [index, glyph] of page.glyphs.entries()) {
    const expected = sample.glyphs[index]!;
    assert.equal(glyph.fontName.split("+").at(-1), sample.font);
    assert.equal(glyph.fontSize, 12);
    assert.ok(Math.abs(glyph.matrix[4] - expected.x) < 0.001, `glyph ${index} X: ${glyph.matrix[4]} / ${expected.x}`);
    assert.ok(Math.abs(792 - glyph.baselineY - expected.y) < 0.001, `glyph ${index} baseline`);
    const color = colors?.[index]?.color ?? [0x34, 0x66, 0xa3];
    for (const [channel, value] of Object.entries(glyph.color))
      assert.ok(Math.abs(value - color[["r", "g", "b"].indexOf(channel)]! / 255) < 0.001);
  }
});

const encode = (text: string) => new TextEncoder().encode(text);
const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
function document(body: string, family: string) {
  return createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${namespaces}><office:automatic-styles><style:style style:name="Red" style:family="text"><style:text-properties fo:color="#CC0000"/></style:style><style:style style:name="Narrow" style:family="paragraph"><style:paragraph-properties fo:margin-right="360pt"/></style:style></office:automatic-styles><office:body><office:text><text:p text:style-name="Narrow">${body}</text:p></office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${namespaces}><office:styles><style:default-style style:family="paragraph"><style:text-properties fo:font-family="${family}" fo:font-size="12pt" fo:color="#3466A3"/><style:paragraph-properties fo:margin-top="0pt" fo:margin-bottom="0pt"/></style:default-style></office:styles><office:automatic-styles><style:page-layout style:name="Page"><style:page-layout-properties fo:page-width="612pt" fo:page-height="792pt" fo:margin="54pt"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Standard" style:page-layout-name="Page"/></office:master-styles></office:document-styles>`)
  });
}

for (const route of ["command", "sync"] as const)
for (const family of ["Arial", "Times New Roman", "Courier New"])
for (const mode of ["manual-counted", "manual-ordinary", "manual-plain"])
it(`keeps equivalent spans, blank lines and repeated manual gaps: ${family} ${mode} (${route})`, async () => {
  const gap = mode === "manual-counted" ? '<text:s text:c="2"/>' : mode === "manual-ordinary" ? "  " : "";
  const sample = recorded.find(sample => sample.family === family && sample.mode === mode)!;
  const after = sample.glyphs.find(glyph => glyph.text === "A")!;
  const firstY = sample.glyphs[0]!.y, pitch = after.y - firstY;
  const plain = await convert(document(`  Before<text:line-break/><text:span text:style-name="Red">${gap}</text:span>After<text:line-break/><text:line-break/>${gap}After<text:line-break/>${gap}After`, family), route);
  const split = await convert(document(`<text:span> </text:span> <text:span>Be</text:span>fore<text:span><text:line-break/></text:span><text:span text:style-name="Red"><text:span>${gap}</text:span></text:span><text:span>Af</text:span>ter<text:span><text:line-break/><text:span><text:line-break/></text:span>${gap}Af</text:span>ter<text:line-break/><text:span>${gap}</text:span>After`, family), route);
  const glyphs = (page: typeof plain) => page.glyphs.map(glyph => ({text: glyph.unicode, font: glyph.fontName.split("+").at(-1), size: glyph.fontSize, color: glyph.color, x: Math.round(glyph.matrix[4] * 1000), y: Math.round(glyph.baselineY * 1000)}));
  assert.deepEqual(glyphs(split), glyphs(plain));
  const afters = plain.glyphs.filter(glyph => glyph.unicode === "A");
  assert.equal(afters.length, 3);
  for (const [index, glyph] of afters.entries()) {
    // A real color boundary can round its preceding blank portion to a twip.
    assert.ok(Math.abs(glyph.matrix[4] - after.x) < (index === 0 ? 0.05 : 0.001), `${index}: ${glyph.matrix[4]} / ${after.x}`);
    assert.ok(Math.abs(792 - glyph.baselineY - (firstY + pitch * [1, 3, 4][index]!)) < 0.001);
  }
  const spaces = mode === "manual-counted" ? 2 : mode === "manual-ordinary" ? 1 : 0;
  assert.equal(plain.glyphs.map(glyph => glyph.unicode).join(""), "Before" + (" ".repeat(spaces) + "After").repeat(3));
  assert.equal(plain.glyphs.filter(glyph => glyph.color.r === 0.8 && glyph.color.g === 0).length, spaces);
  assert.ok(plain.glyphs.every(glyph => glyph.fontSize === 12 && glyph.fontName.split("+").at(-1) === sample.font));
});

for (const route of ["command", "sync"] as const)
it(`omits automatic-wrap gaps after an indented manual continuation (${route})`, async () => {
  const page = await convert(document('Before<text:line-break/><text:s text:c="2"/>After After After After After', "Courier New"), route);
  const lines = new Map<number, (typeof page.glyphs)[number][]>();
  for (const glyph of page.glyphs) {
    if (!lines.has(glyph.baselineY)) lines.set(glyph.baselineY, []);
    lines.get(glyph.baselineY)!.push(glyph);
  }
  const rendered = [...lines.values()];
  assert.ok(rendered.length > 2);
  assert.equal(rendered[0]!.map(glyph => glyph.unicode).join(""), "Before");
  assert.equal(rendered[1]!.slice(0, 3).map(glyph => glyph.unicode).join(""), "  A");
  for (const line of rendered.slice(2)) {
    assert.equal(line[0]!.unicode, "A");
    assert.ok(Math.abs(line[0]!.matrix[4] - 54.1) < 0.001);
  }
  assert.equal(page.glyphs.filter(glyph => glyph.unicode !== " ").map(glyph => glyph.unicode).join(""), "Before" + "After".repeat(5));
});

for (const family of ["Arial", "Times New Roman", "Courier New"])
for (const counts of [[1], [2], [3], [1, 3], [2, 1, 3]])
it(`retains authored glyphs on blank manual lines: ${family} ${counts}`, async () => {
  const body = "Before<text:line-break/>" + counts.map(count => `<text:span text:style-name="Red"><text:s text:c="${count}"/></text:span><text:line-break/>`).join("") + '<text:s text:c="1"/>After';
  const page = await convert(document(body, family), "command");
  assert.equal(page.glyphs.map(glyph => glyph.unicode).join(""), "Before" + " ".repeat(counts.reduce((sum, count) => sum + count, 1)) + "After");
  const sample = expanded.find(sample => sample.family === family && sample.mode === "blank-between")!;
  const spaces = sample.glyphs.filter(glyph => glyph.text === " ");
  const firstY = sample.glyphs[0]!.y, pitch = spaces[0]!.y - firstY;
  let offset = 6;
  for (const [line, count] of counts.entries()) {
    for (let index = 0; index < count; index++) {
      const glyph = page.glyphs[offset++]!;
      assert.equal(glyph.unicode, " ");
      assert.equal(glyph.fontName.split("+").at(-1), sample.font);
      assert.equal(glyph.fontSize, 12);
      assert.deepEqual(glyph.color, {r: 0.8, g: 0, b: 0});
      assert.ok(Math.abs(glyph.matrix[4] - (spaces[0]!.x + index * (spaces[1]!.x - spaces[0]!.x))) < 0.001);
      assert.ok(Math.abs(792 - glyph.baselineY - (firstY + (line + 1) * pitch)) < 0.001);
    }
  }
  const after = page.glyphs[offset + 1]!;
  assert.equal(after.unicode, "A");
  assert.ok(Math.abs(after.matrix[4] - sample.glyphs.find(glyph => glyph.text === "A")!.x) < 0.001);
  assert.ok(Math.abs(792 - after.baselineY - (firstY + (counts.length + 1) * pitch)) < 0.001);
});

for (const failure of ["none", "output limit", "cancel", "storage"] as const)
it(`keeps manual-gap output bounded and atomic on ${failure}`, async t => {
  const input = document('Before<text:line-break/><text:s text:c="2"/><text:line-break/><text:s text:c="1"/>After', "Arial");
  const original = input.slice(), previous = encode("previous PDF"), backing = createMemoryFuseFileSystem();
  const scratch = new Set<unknown>(), controller = new AbortController();
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {
      const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;
    },
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);}
  };
  const read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  let largestRead = 0, largestWrite = 0, injected = false;
  t.mock.method(PagedStorage.prototype, "read", async function(this: PagedStorage, position: number, length: number) {
    largestRead = Math.max(largestRead, length); return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    largestWrite = Math.max(largestWrite, bytes.length);
    if (new TextDecoder().decode(bytes).includes("LiberationSans")) {
      injected = true;
      if (failure === "cancel") controller.abort();
      if (failure === "storage") throw new Error("font storage failed");
    }
    return write.call(this, position, bytes);
  });
  try {
    await writeFuseFile(fs, "/input.odt", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    const operation = runSofficeFileCli(["--headless", "--convert-to", "pdf", "/input.odt"], {filesystem: fs,
      stdout: {async write() {}}, stderr: {async write() {}}, signal: controller.signal,
      limits: failure === "output limit" ? {maxOutputBytes: 1000} : {}});
    if (failure === "none" || failure === "storage") assert.equal((await operation).exitCode, failure === "none" ? 0 : 1);
    else await assert.rejects(operation, failure === "cancel" ? {name: "AbortError"} : /limit/i);
    assert.ok(injected);
    assert.equal(scratch.size, 0);
    assert.ok(largestRead <= 16384 && largestWrite <= 16384);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
    if (failure !== "none") assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
  } finally {await fs.destroy();}
});

it("preserves synchronous input and previous output if serialization fails after manual-gap painting", t => {
  const input = document('Before<text:line-break/>  After', "Arial"), original = input.slice(), previous = encode("previous PDF");
  const files = new Map([["/input.odt", input], ["/output/input.pdf", previous]]);
  let painted = false;
  t.mock.method(PdfDocument.prototype, "save", function(this: PdfDocument) {
    assert.equal(this.getPage(0).evaluateDisplayList().glyphs.map(glyph => glyph.unicode).join(""), "Before After");
    painted = true;
    throw new Error("serialization failed");
  });
  const result = runSofficeCliSync(args, files);
  assert.ok(painted);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("serialization failed"));
  assert.equal(result.stdout, "");
  assert.deepEqual([...files], [["/input.odt", original], ["/output/input.pdf", previous]]);
});
