import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCliSync} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const ns = 'xmlns:office="office" xmlns:style="style" xmlns:text="text" xmlns:fo="fo"';
const span = (body: string, style = "T1") => `<text:span text:style-name="${style}">${body}</text:span>`;
function document(body: string) {
  return createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${ns}><office:automatic-styles><style:style style:name="P" style:family="paragraph"><style:paragraph-properties fo:margin-top="0pt" fo:margin-bottom="0pt"/></style:style>${[12, 24].map((size, i) => `<style:style style:name="T${i + 1}" style:family="text"><style:text-properties fo:font-family="Arial" fo:font-size="${size}pt" fo:font-weight="normal" style:letter-kerning="false"${i ? ' fo:color="#0000ff"' : ""}/></style:style>`).join("")}<style:style style:name="Other" style:family="text"><style:text-properties fo:font-family="Times New Roman" fo:font-size="36pt" fo:font-weight="bold" fo:font-style="italic"/></style:style></office:automatic-styles><office:body><office:text><text:p text:style-name="P">${body}</text:p></office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${ns}><office:automatic-styles><style:page-layout style:name="PM"><style:page-layout-properties fo:page-width="612pt" fo:page-height="792pt" fo:margin="72pt"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Standard" style:page-layout-name="PM"/></office:master-styles></office:document-styles>`)
  });
}
async function convert(body: string, route: "sync" | "command") {
  const input = document(body), original = input.slice(), args = ["--convert-to", "pdf", "/input.odt"];
  if (route === "sync") {
    const files = new Map([["/input.odt", input]]), result = runSofficeCliSync(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.odt"), original);
    assert.deepEqual([...files.keys()], ["/input.odt", "/input.pdf"]);
    return PdfDocument.load(files.get("/input.pdf")!);
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = await createSofficeCommand().execute({command: "soffice", fs, cwd: "/", env: {}, signal: new AbortController().signal,
      ...createCommandArguments(args), stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => new TextDecoder().decode(e.name)).sort(), ["input.odt", "input.pdf"]);
    return PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
  } finally {await fs.destroy();}
}

// Recorded actual Matbee 2.7.2 WASM, LibreOfficeDev 24.8.8.0.0,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Empty-large has
// exactly one ordinary space. Discarded same/large spans share its origins;
// plain text and equivalent nonempty sibling spans share the continuous row.
const before = [72.1, 80.092, 86.764, 90.088, 96.76, 100.756, 107.428];
const after = [110.8, 118.792, 122.116, 125.44, 132.112];
const continuous = [110.752, 118.744, 122.068, 125.392, 132.064];
for (const route of ["sync", "command"] as const) for (const sample of [
  {name: "empty large", body: span(`Before ${span("", "T2")}After`), boundary: true},
  {name: "discarded large", body: span(`Before ${span(" ", "T2")}After`), boundary: true},
  {name: "discarded same", body: span(`Before ${span(" ")}After`), boundary: true},
  {name: "plain", body: span("Before  After"), boundary: false},
  {name: "equivalent siblings", body: span("Before ") + span(" After"), boundary: false},
]) it(`ODT ${route} preserves recorded ${sample.name} portion origins`, async () => {
  const pdf = await convert(sample.body, route), page = pdf.getPage(0), display = page.evaluateDisplayList();
  assert.equal(pdf.pageCount, 1);
  assert.equal(display.glyphs.map(g => g.unicode).join(""), "Before After");
  assert.equal(display.paths.length, 0); assert.equal(display.images.length, 0);
  const expected = [...before, ...sample.boundary ? after : continuous];
  for (const [i, glyph] of display.glyphs.entries()) {
    assert.ok(Math.abs(glyph.matrix[4] - expected[i]!) < 0.0001, `${sample.name} glyph ${i}: ${glyph.matrix[4]} vs ${expected[i]}`);
    assert.ok(Math.abs(page.height - glyph.baselineY - 83.25) < 0.0001);
    assert.equal(glyph.fontName.split("+").at(-1), "LiberationSans");
    assert.equal(glyph.fontSize, 12); assert.deepEqual(glyph.color, {r: 0, g: 0, b: 0});
  }
});

// These are preservation/metamorphic checks around the recorded empty hint.
// They do not claim independent oracle measurements for each authored variant.
for (const route of ["sync", "command"] as const) it(`ODT ${route} resolves empty hints without carrying font boxes or repeating the boundary`, async () => {
  const reference = (await convert(span(`Before ${span("", "T2")}After`), route)).getPage(0).evaluateDisplayList();
  for (const empty of [span("", "Other"), span(span("", "T1"), "Other"), span(""), '<text:span text:style-name="T1"/>', '<text:span text:style-name="T2"/>', span(span("", "T1"), "T2"), span(span("", "T2"), "T1"), span("", "T2").repeat(50)]) {
    const actual = (await convert(span(`Before ${empty}After`), route)).getPage(0).evaluateDisplayList();
    assert.deepEqual(actual, reference, empty);
  }
  for (const suffix of ["After", `Af${span("ter")}`, `A${span("f")}t${span("e")}r`]) {
    const actual = (await convert(span(`Before ${span("", "T2")}${suffix}`), route)).getPage(0).evaluateDisplayList();
    assert.deepEqual(actual.glyphs.map(({textShow: _textShow, ...glyph}) => glyph), reference.glyphs.map(({textShow: _textShow, ...glyph}) => glyph), suffix);
  }
  const plain = (await convert(span("Before After"), route)).getPage(0).evaluateDisplayList();
  for (const body of [span(`Before ${span("", "Missing")}After`), span("Before <text:span/>After"), span("Before <text:span> </text:span>After"), span("", "T2") + span("Before After"), span("Before After") + span("", "T2")]) {
    const actual = (await convert(body, route)).getPage(0).evaluateDisplayList();
    assert.deepEqual(actual.glyphs.map(({textShow: _textShow, ...glyph}) => glyph), plain.glyphs.map(({textShow: _textShow, ...glyph}) => glyph), body);
  }
  for (const [i, glyph] of reference.glyphs.entries()) {
    const original = plain.glyphs[i]!;
    assert.ok(Math.abs(glyph.advanceWidth - original.advanceWidth) < 1e-9);
    assert.equal(glyph.fontSize, original.fontSize);
    assert.equal(glyph.fontName, original.fontName);
    const outline = (g: typeof glyph) => g.outline?.segments.map(segment => Object.fromEntries(Object.entries(segment).map(([key, value]) =>
      [key, typeof value === "number" ? Number((value - g.matrix[key.startsWith("x") ? 4 : 5]).toFixed(6)) : value])));
    assert.deepEqual(outline(glyph), outline(original));
  }
});

for (const failure of ["input limit", "output limit", "cancellation"] as const)
it(`keeps empty inline conversion atomic on ${failure}`, async () => {
  const input = document(span(`Before ${span("", "T2").repeat(100)}After`)), previous = encode("previous PDF");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancel empty inline conversion");
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.pdf", previous);
    await assert.rejects(async () => createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 100} : {}}).execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", "pdf", "/input.odt"]),
      signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {if (failure === "cancellation") controller.abort(reason);}}, stderr: {async write() {}}
    }), failure === "cancellation" ? error => error === reason : {message: failure === "input limit" ? "Input byte limit exceeded" : "Output byte limit exceeded"});
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => new TextDecoder().decode(e.name)).sort(), ["input.odt", "input.pdf"]);
  } finally {await fs.destroy();}
});

for (const cancel of [false, true]) it(`retains empty boundaries through UTF-8 offsets and paged storage (cancel=${cancel})`, async () => {
  const {PagedStorage} = await import("@poe-code/safe-fs/storage");
  const {openRetainedXml} = await import("@poe-code/office-xml");
  const {RetainedOfficeBlocks} = await import("./retained-office-blocks.js");
  const {SpanMap} = await import("./retained-office-xml.js");
  const {retainOdtBlocks} = await import("./retained-odt-blocks.js");
  const {odtPdfBlocks} = await import("./odt-blocks.js");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), signal = controller.signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal}, 1);
  const prefix = "é".repeat(8193) + "Before ";
  const source = `<office ${ns}><style:style style:name="Normal" style:family="text"><style:text-properties fo:font-family="Arial" fo:font-size="12pt"/></style:style><style:style style:name="Large" style:family="text"><style:text-properties fo:font-size="24pt"/></style:style><office:text><text:p>${span(`${prefix}${span(span(" \t\n".repeat(16385), "Normal"), "Large")}After `, "Normal")}</text:p></office:text></office>`;
  const xml = await openRetainedXml(toByteSource(source), {signal, workingStorage: {fs, directory: "/"}});
  const blocks = new RetainedOfficeBlocks(storage, signal), write = storage.write.bind(storage), reason = new Error("stop empty span traversal");
  let spans = 0;
  storage.write = async (position, bytes) => {
    assert.ok(bytes.length <= 16384);
    if (bytes.length === 200 && ++spans === 2 && cancel) controller.abort(reason);
    return write(position, bytes);
  };
  try {
    const operation = retainOdtBlocks(xml, storage, signal, blocks, new SpanMap(storage, signal));
    if (cancel) await assert.rejects(operation, error => error === reason);
    else {
      await operation;
      let text = "";
      const decoder = new TextDecoder();
      for await (const bytes of blocks.streamBlock(blocks.snapshot(), 0)) text += decoder.decode(bytes, {stream: true});
      text += decoder.decode();
      assert.equal(text, prefix + "After ");
      const styles = [];
      for await (const style of blocks.styles(blocks.snapshot(), 0)) if (style.length) styles.push(style);
      assert.ok(styles.every(style => style.size === 12));
      assert.deepEqual(styles.filter(style => style.portionStart === style.start).map(style => style.start), [encode(prefix).length]);
      const [block] = odtPdfBlocks(encode(source), new Map());
      assert.equal(block!.text, text);
      assert.deepEqual(block!.portionBoundaries, [prefix.length]);
    }
    assert.ok(spans >= 2);
  } finally {await xml.close(); await storage.close(); await fs.destroy();}
});
