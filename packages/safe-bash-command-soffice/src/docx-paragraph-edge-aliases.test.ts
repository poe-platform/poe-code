import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import cases from "./fixtures/docx-paragraph-edge-aliases/glyphs.json" with {type: "json"};

const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
const encode = (text: string) => new TextEncoder().encode(text);
type Route = "command" | "file" | "async" | "sync";
async function convert(input: Uint8Array, route: Route) {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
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
  } finally { await fs.destroy(); }
}

// Recorded actual LibreOffice WASM (@matbee/libreoffice-converter 2.7.2),
// with the original inputs: 120/240pt inline extent, bidi 0/1, left/right/start/end.
for (const route of ["command", "file", "async", "sync"] as const)
for (const [name, expected] of Object.entries(cases))
it(`resolves body paragraph edges against WASM: ${name} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-paragraph-edge-aliases/${name}.docx`, import.meta.url)));
  const page = await convert(input, route);
  assert.equal(page.paths.length, 0);
  assert.equal(page.glyphs.map(g => g.unicode).join(""), expected.text);
  assert.equal(page.glyphs.length, expected.x.length);
  for (const [index, glyph] of page.glyphs.entries()) {
    assert.ok(Math.abs(glyph.matrix[4] - expected.x[index]!) < 0.17, `glyph ${index}: ${glyph.matrix[4]} != ${expected.x[index]}`);
    assert.equal(792 - glyph.baselineY, expected.y);
    assert.equal(glyph.fontName, expected.font);
    assert.equal(glyph.fontSize, expected.size);
    assert.deepEqual(glyph.color, {r: 0, g: 0, b: 0});
  }
});

const style = (id: string, properties: string, base = "") => `<w:style w:type="paragraph" w:styleId="${id}">${base ? `<w:basedOn w:val="${base}"/>` : ""}<w:pPr>${properties}</w:pPr></w:style>`;
const jc = (value: string) => `<w:jc w:val="${value}"/>`;
function authored(properties: string, definitions = "") {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns}><w:body><w:p><w:pPr>${properties}<w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/><w:ind w:right="3840"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/></w:rPr><w:t>One two three</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:left="1800" w:right="1800"/></w:sectPr></w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles ${ns}>${definitions}</w:styles>`)
  });
}
for (const route of ["command", "sync"] as const)
for (const [alias, physical] of [["start", "left"], ["end", "right"]] as const)
for (const bidi of [0, 1])
it(`inherits and overrides ${alias} paragraph styles before bidi ${bidi} (${route})`, async () => {
  const direction = `<w:bidi w:val="${bidi}"/>`, selected = '<w:pStyle w:val="Child"/>';
  const definitions = style("Base", jc(alias) + direction) + style("Child", "", "Base");
  const expected = await convert(authored(jc(physical) + direction), route);
  assert.deepEqual(await convert(authored(selected, definitions), route), expected, "basedOn alias and direction");
  assert.deepEqual(await convert(authored(selected + jc(alias) + direction, style("Child", jc("center") + "<w:bidi/>")), route), expected, "direct alias and explicit bidi 0 override inherited properties");
  assert.deepEqual(await convert(authored(selected + jc("left") + direction, definitions), route), await convert(authored(jc("left") + direction), route), "direct left resets inherited alias");
  assert.deepEqual(await convert(authored(selected, style("Base", jc("center")) + style("Child", jc(alias) + direction, "Base")), route), expected, "nearest named alias overrides base");
  assert.deepEqual(await convert(authored(direction, `<w:docDefaults><w:pPrDefault><w:pPr>${jc(alias)}</w:pPr></w:pPrDefault></w:docDefaults>`), route), expected, "document default alias");
});

for (const route of ["command", "file"] as const)
for (const failure of ["output limit", "cancel publication"] as const)
it(`keeps alias conversion atomic on ${failure} (${route})`, async () => {
  const input = authored('<w:bidi/>' + jc("start")), original = input.slice(), previous = encode("existing PDF");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), scratch = new Set<unknown>();
  const createAnonymous = fs.createAnonymous!.bind(fs), release = fs.release.bind(fs), publish = fs.publish!.bind(fs);
  fs.createAnonymous = async (...args) => {const entry = await createAnonymous(...args); scratch.add(entry.fh); return entry;};
  fs.release = async (...args) => {scratch.delete(args[1]); return release(...args);};
  fs.publish = async (...args) => {if (failure === "cancel publication") controller.abort(); return publish(...args);};
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const limits = failure === "output limit" ? {maxOutputBytes: 8} : {};
    const context = {signal: controller.signal, stdout: {async write() {}}, stderr: {async write() {}}};
    const operation = route === "file" ? runSofficeFileCli(args, {filesystem: fs, limits, ...context})
      : createSofficeCommand({limits}).execute({fs, cwd: "/", command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource(""), ...context});
    await assert.rejects(async () => operation, failure === "output limit" ? {message: "Output byte limit exceeded"} : {name: "AbortError"});
    assert.equal(scratch.size, 0, "temporary storage released");
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await fs.destroy();}
});
