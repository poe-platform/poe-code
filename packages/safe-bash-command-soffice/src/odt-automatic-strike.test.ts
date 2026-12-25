import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {openRetainedXml} from "@poe-code/office-xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive} from "./index.js";
import {RetainedOfficeBlocks} from "./retained-office-blocks.js";
import {SpanMap} from "./retained-office-xml.js";
import {retainOdtBlocks} from "./retained-odt-blocks.js";
import reference from "./fixtures/odt-automatic-strike.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const span = (text: string, style = "T1") => `<text:span text:style-name="${style}">${text}</text:span>`;
function fixture(family: string, mode: string, enabled: boolean) {
  const body = mode === "flat" ? "Test Middle End" : mode === "empty-space" ? `Test${span(" ", "Empty")}Middle End`
    : mode === "same-space" ? `Test${span(" ")}Middle End` : mode === "same-word" ? `Test ${span("Middle")} End`
    : mode === "adjacent-equal" ? span("Test ") + span("Middle") + span(" End") : span(`Test ${span("Middle")} End`);
  const content = `<?xml version="1.0" encoding="UTF-8"?><office:document-content xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:xlink="http://www.w3.org/1999/xlink" office:version="1.2"><office:automatic-styles><style:style style:name="P1" style:family="paragraph" style:parent-style-name="Base" style:master-page-name="Standard"><style:paragraph-properties fo:margin-top="0pt" fo:margin-bottom="0pt"/><style:text-properties/></style:style>${["T1", "T0", "Empty"].map(name => `<style:style style:name="${name}" style:family="text"><style:text-properties ${enabled && name !== "Empty" ? `style:text-line-through-style="${name === "T1" ? "solid" : "none"}"` : ""}/></style:style>`).join("")}</office:automatic-styles><office:body><office:text><text:p text:style-name="P1">${body}</text:p></office:text></office:body></office:document-content>`;
  return createStoredZipArchive({mimetype: encode("application/vnd.oasis.opendocument.text"), "content.xml": encode(content),
    "styles.xml": encode(`<?xml version="1.0" encoding="UTF-8"?><office:document-styles xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" office:version="1.2"><office:styles><style:style style:name="Base" style:family="paragraph"><style:text-properties fo:font-family="${family}" fo:font-size="12.5pt" fo:font-weight="normal" fo:font-style="normal" fo:color="#3466A3" ${enabled ? 'style:text-line-through-style="solid"' : ""}/></style:style></office:styles><office:automatic-styles><style:page-layout style:name="pm1"><style:page-layout-properties fo:page-width="8.5in" fo:page-height="11in" fo:margin-left="0.75in" fo:margin-top="0.75in" fo:margin-right="0.75in" fo:margin-bottom="0.75in"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Standard" style:page-layout-name="pm1"/></office:master-styles></office:document-styles>`),
    "META-INF/manifest.xml": encode("<?xml version=\"1.0\" encoding=\"UTF-8\"?><manifest:manifest xmlns:manifest=\"urn:oasis:names:tc:opendocument:xmlns:manifest:1.0\" manifest:version=\"1.2\"><manifest:file-entry manifest:full-path=\"/\" manifest:media-type=\"application/vnd.oasis.opendocument.text\"/><manifest:file-entry manifest:full-path=\"content.xml\" manifest:media-type=\"text/xml\"/><manifest:file-entry manifest:full-path=\"styles.xml\" manifest:media-type=\"text/xml\"/></manifest:manifest>")});
}

// Recorded @matbee/libreoffice-converter 2.7.2, LibreOfficeDev 24.8.8.0.0
// Emscripten, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0.
// Six redeclared-strike targets and thirty plain/empty/equal-hint controls.
// Recorded controls include whole-page comparisons at 144, 288 and 576 DPI.
// CI uses compact glyph/stroke geometry without invoking a reference runtime.
for (const sample of reference) it(`retains recorded automatic strike portions: ${sample.name}`, async () => {
  const input = fixture(sample.family, sample.mode, sample.enabled), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = await createSofficeCommand().execute({command: "soffice", fs, cwd: "/", env: {},
      signal: new AbortController().signal, ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.odt"]),
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}});
    assert.equal(result.exitCode, 0);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf")), page = pdf.getPage(0), display = page.evaluateDisplayList();
    assert.equal(pdf.pageCount, 1);
    assert.deepEqual([page.width, page.height], [612, 792]);
    assert.equal(display.images.length, 0);
    assert.equal(display.glyphs.map(g => g.unicode).join(""), "Test Middle End");
    for (const [index, glyph] of display.glyphs.entries()) {
      assert.equal(glyph.fontName, sample.font);
      assert.equal(glyph.fontSize, 12.5);
      assert.ok(Math.abs(glyph.matrix[4] - sample.x[index]!) < 0.00005, `glyph ${index} x: ${glyph.matrix[4]} vs ${sample.x[index]}`);
      assert.ok(Math.abs(page.height - glyph.baselineY - sample.y) < 0.00005);
      assert.deepEqual(glyph.color, {r: 52 / 255, g: 102 / 255, b: 163 / 255});
    }
    assert.equal(display.paths.length, sample.strokes.length);
    for (const [index, path] of display.paths.entries()) {
      const expected = sample.strokes[index]!, [start, end] = path.segments;
      assert.equal(path.segments.length, 2);
      assert.ok(start?.kind === "move" && end?.kind === "line");
      [start.x, page.height - start.y, end.x, page.height - end.y].forEach((value, axis) =>
        assert.ok(Math.abs(value - expected.line[axis]!) < 0.00005, `stroke ${index}, axis ${axis}: ${value} vs ${expected.line[axis]}`));
      assert.ok(Math.abs(path.strokeWidth - expected.width) < 0.00005);
      assert.ok(path.strokeColor);
      [path.strokeColor.r, path.strokeColor.g, path.strokeColor.b].forEach((value, axis) => assert.ok(Math.abs(value - expected.color[axis]!) < 0.000001));
    }
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => new TextDecoder().decode(e.name)).sort(), ["input.odt", "input.pdf"]);
  } finally {await fs.destroy();}
});

function retainedContent(body: string, strike = "solid", underline = "none") {
  return encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0"><office:automatic-styles>
    <style:style style:name="P" style:family="paragraph"><style:text-properties style:text-line-through-style="${strike}" style:text-underline-style="${underline}" style:text-scale="32767%"/></style:style>
    ${[["T1", 'style:text-line-through-style="solid"'], ["T0", 'style:text-line-through-style="none"'], ["T2", 'style:text-line-through-type="double"'], ["U", 'style:text-underline-style="solid"'], ["U0", 'style:text-underline-style="none"'], ["Empty", ""]].map(([name, properties]) => `<style:style style:name="${name}" style:family="text"><style:text-properties ${properties}/></style:style>`).join("")}
    <style:style style:name="Child" style:family="text" style:parent-style-name="T1"/>
    </office:automatic-styles><office:body><office:text><text:p text:style-name="P">${body}</text:p></office:text></office:body></office:document-content>`);
}

for (const sample of [
  {name: "paragraph inheritance", body: `A${span("BC", "Empty")}D`, boundaries: []},
  {name: "redundant declaration", body: `A${span("BC")}D`, boundaries: [1, 3]},
  {name: "style parent declaration", body: `A${span("BC", "Child")}D`, boundaries: [1, 3]},
  {name: "equal siblings", body: `A${span("B")}${span("C")}D`, boundaries: [1, 3]},
  {name: "equal nested hints", body: `A${span(`B${span("C")}D`)}E`, boundaries: [1, 4]},
  {name: "nested inheritance", body: `A${span(`B${span("C", "Empty")}D`)}E`, boundaries: [1, 4]},
  {name: "explicit none on plain paragraph", body: `A${span("BC", "T0")}D`, strike: "none", boundaries: [1, 3]},
  {name: "explicit none and restore", body: span(`A${span("BC", "T0")}D`), boundaries: [1, 3], strikes: [true, false, true]},
  {name: "different strike values", body: span("A") + span("B", "T2") + span("C"), boundaries: [1, 2], strikes: [true, "double", true]},
  {name: "strike inside an underline declaration", body: span(`A${span("BC")}D`, "U"), underline: "solid", boundaries: [1, 3]},
  {name: "underline inside a strike declaration", body: span(`A${span("BC", "U")}D`), underline: "solid", boundaries: [1, 3]},
  {name: "explicit no-underline inside strike", body: span(`A${span("BC", "U0")}D`), boundaries: [1, 3]},
  {name: "mixed decoration siblings", body: span("A", "U") + span("B") + span("C", "U"), underline: "solid", boundaries: [1, 2]},
]) it(`retains independent strike hints: ${sample.name}`, async () => {
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal}, 1);
  const xml = await openRetainedXml(toByteSource(retainedContent(sample.body, sample.strike, sample.underline)), {signal, workingStorage: {fs, directory: "/"}});
  try {
    const blocks = new RetainedOfficeBlocks(storage, signal);
    await retainOdtBlocks(xml, storage, signal, blocks, new SpanMap(storage, signal));
    const styles = [];
    for await (const style of blocks.styles(blocks.snapshot(), 0)) styles.push(style);
    assert.deepEqual(styles.flatMap(style => style.portionStart === undefined ? [] : [style.portionStart]), sample.boundaries);
    assert.ok(styles.every(style => style.horizontalScale === 32767), "stack restores the full horizontal scale independently");
    if (sample.strikes) assert.deepEqual(styles.map(style => style.strike), sample.strikes);
  } finally {await xml.close(); await storage.close(); await fs.destroy();}
});

for (const cancel of [false, true]) it(`keeps strike hints in bounded paged span records (cancel=${cancel})`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), signal = controller.signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal}, 1);
  const prefix = "é".repeat(8193);
  let nested = "C";
  for (let depth = 0; depth < 24; depth++) nested = span(nested, depth % 2 ? "Empty" : "T1");
  const xml = await openRetainedXml(toByteSource(retainedContent(`${prefix}${span(`B${nested}D`)}E`)), {signal, workingStorage: {fs, directory: "/"}});
  const blocks = new RetainedOfficeBlocks(storage, signal), write = storage.write.bind(storage), read = storage.read.bind(storage);
  const reason = new Error("stop strike hint retention");
  let records = 0;
  storage.write = async (position, bytes) => {
    assert.ok(bytes.length <= 16384);
    if (bytes.length === 200 && ++records === 2 && cancel) controller.abort(reason);
    return write(position, bytes);
  };
  storage.read = async (position, size) => {assert.ok(size <= 16384); return read(position, size);};
  try {
    const operation = retainOdtBlocks(xml, storage, signal, blocks, new SpanMap(storage, signal));
    if (cancel) await assert.rejects(operation, error => error === reason);
    else {
      await operation;
      const boundaries = [];
      for await (const style of blocks.styles(blocks.snapshot(), 0)) {
        if (style.portionStart !== undefined) boundaries.push(style.portionStart);
        assert.equal(style.horizontalScale, 32767);
      }
      assert.deepEqual(boundaries, [encode(prefix).length, encode(prefix).length + 3]);
    }
    assert.equal(records, cancel ? 2 : 25);
  } finally {await xml.close(); await storage.close(); await fs.destroy();}
});

for (const failure of ["input limit", "output limit", "cancellation"] as const)
it(`keeps automatic strike output atomic on ${failure}`, async () => {
  const input = fixture("Arial", "same-word", true), previous = encode("previous PDF");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancel strike portions");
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
