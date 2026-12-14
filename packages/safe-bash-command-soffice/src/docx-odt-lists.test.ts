import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.localName === "s") return " ".repeat(Number(attr(node, "c") ?? 1));
  if (node.localName === "tab") return "\t";
  if (node.localName === "line-break") return "\n";
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
function inspect(output: Uint8Array) {
  const parts = readZipArchiveEntries(output), header = new DataView(output.buffer, output.byteOffset);
  assert.equal(decode(parts.get("mimetype")), "application/vnd.oasis.opendocument.text");
  assert.equal(header.getUint16(8, true), 0);
  assert.equal(header.getUint16(28, true), 0);
  assert.equal(decode(output.subarray(30, 38)), "mimetype");
  const content = [...elements(parseXml(decode(parts.get("content.xml")), {retainContent: true}))];
  const styles = [...elements(parseXml(decode(parts.get("styles.xml"))))];
  const manifest = [...elements(parseXml(decode(parts.get("META-INF/manifest.xml"))))];
  for (const node of manifest.filter(node => node.localName === "file-entry")) {
    const path = attr(node, "full-path")!;
    if (path !== "/") assert.ok(parts.has(path), path);
  }
  for (const node of [...content, ...styles]) {
    const name = attr(node, "style-name");
    if (name) assert.ok([...content, ...styles].some(style => attr(style, "name") === name), name);
  }
  const common = styles.find(node => node.localName === "styles")!.children;
  const automatic = [...content, ...styles.filter(node => node.localName === "automatic-styles").flatMap(node => node.children)];
  for (const level of content.filter(node => node.localName.startsWith("list-level-style-"))) {
    const name = attr(level, "style-name");
    assert.equal(common.filter(node => attr(node, "name") === name).length, 1, "list labels resolve exactly one named character style");
    assert.ok(!automatic.some(node => attr(node, "name") === name), "list label styles must not be automatic");
  }
  for (const span of content.filter(node => node.localName === "span")) {
    const name = attr(span, "style-name");
    assert.ok(content.some(node => node.localName === "style" && attr(node, "name") === name), "inline styles stay automatic");
    assert.ok(!common.some(node => attr(node, "name") === name));
  }
  assert.equal(new Set(common.map(node => attr(node, "name")).filter(Boolean)).size, common.filter(node => attr(node, "name")).length);
  return [...content, ...common];
}
// Recorded LibreOffice WASM 2.7.2 output: one editable decimal list, start 27,
// three items with no literal number prefixes. Reread pixels and glyph positions match.
const numberedInput = new Uint8Array(readFileSync(new URL("./fixtures/docx-odt-numbered-list/source.docx", import.meta.url)));
const bulletInput = new Uint8Array(readFileSync(new URL("./fixtures/docx-odt-bullet-list/source.docx", import.meta.url)));
function verify(output: Uint8Array, bullet = false) {
  const content = inspect(output), body = content.find(node => node.localName === "text")!;
  assert.deepEqual(body.children.map(node => node.localName), ["list"]);
  const list = body.children[0]!;
  assert.deepEqual(list.children.map(node => node.localName), ["list-item", "list-item", "list-item"]);
  assert.deepEqual(list.children.map(text), ["Item 1", "Item 2", "Item 3"]);
  const style = content.find(node => node.localName === "list-style" && attr(node, "name") === attr(list, "style-name"))!;
  const level = style.children[0]!;
  if (bullet) {
    assert.equal(level.localName, "list-level-style-bullet");
    assert.equal(attr(level, "bullet-char"), "•");
    assert.equal(attr(level, "level"), "1");
    assert.ok(!content.some(node => attr(node, "start-value") || attr(node, "continue-list")));
    const marker = content.find(node => node.localName === "style" && attr(node, "name") === attr(level, "style-name"))!.children[0]!;
    assert.equal(attr(marker, "font-family"), "Arial");
    assert.equal(attr(marker, "font-size"), undefined, "unspecified bullet size inherits from the item text");
    const alignment = [...elements(level)].find(node => node.localName === "list-level-label-alignment")!;
    assert.equal(attr(alignment, "label-followed-by"), "space");
    assert.equal(attr(alignment, "margin-left"), "36pt");
    assert.equal(attr(alignment, "text-indent"), "-18pt");
    return;
  }
  assert.equal(level.localName, "list-level-style-number");
  assert.equal(attr(level, "num-format"), "1");
  assert.equal(attr(level, "num-suffix"), ".");
  assert.equal(attr(level, "level"), "1");
  assert.equal(attr(list.children[0]!, "start-value") ?? attr(level, "start-value"), "27");
}

// The bullet source independently records one structured list with three items
// in LibreOffice WASM 2.7.2, with U+2022, Arial, and a space after each label.
for (const bullet of [false, true]) for (const route of ["async", "file", "command"] as const) it(`preserves an editable DOCX ${bullet ? "bullet" : "numbered"} list in ODT (${route})`, async () => {
  const input = bullet ? bulletInput : numberedInput;
  const original = input.slice(), saved = encode("previous"), fs = createMemoryFuseFileSystem();
  const files = new Map([["/source.docx", input], ["/source.odt", saved]]);
  await writeFuseFile(fs, "/source.docx", input); await writeFuseFile(fs, "/source.odt", saved);
  const args = ["--headless", "--convert-to", "odt", "/source.docx"];
  const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}};
  const result = route === "async" ? await runSofficeCli(args, files) : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({
    command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr
  });
  assert.equal(result.exitCode, 0);
  assert.deepEqual(route === "async" ? files.get("/source.docx") : await readFuseFile(fs, "/source.docx"), original);
  verify(route === "async" ? files.get("/source.odt")! : await readFuseFile(fs, "/source.odt"), bullet);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  await fs.destroy();
});

for (const mode of ["success", "input limit", "output limit", "storage", "publish", "cancel"] as const) it(`bounds list ODT I/O and preserves output atomically on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode), saved = encode("previous");
  const input = bulletInput;
  const source = mode === "storage" || mode === "success" ? createStoredZipArchive({...Object.fromEntries(readZipArchiveEntries(input)), "word/padding.bin": new Uint8Array(9 * 1024 * 1024)}) : input;
  await writeFuseFile(fs, "/source.docx", source); await writeFuseFile(fs, "/source.odt", saved);
  const handles = new Set<unknown>();
  let created = 0, closed = 0, chunks = 0;
  const filesystem = new Proxy(fs, {get(target, key) {
    if (key === "createAnonymous") return async (...args: Parameters<NonNullable<typeof fs.createAnonymous>>) => {
      const entry = await target.createAnonymous!(...args); created++; handles.add(entry.fh); return entry;
    };
    if (key === "release") return async (...args: Parameters<typeof fs.release>) => {
      if (handles.delete(args[1])) closed++;
      return target.release(...args);
    };
    if (key === "read") return async (...args: Parameters<typeof fs.read>) => {assert.ok(args[3] <= 16384); return target.read(...args);};
    if (key === "write") return async (...args: Parameters<NonNullable<typeof fs.write>>) => {
      assert.ok(args[3].length <= 16384);
      if (mode === "storage") throw failure;
      return target.write!(...args);
    };
    if (key === "publish") return async (parent: Parameters<NonNullable<typeof fs.publish>>[0], name: Uint8Array, source: AsyncIterable<Uint8Array>, options: Parameters<NonNullable<typeof fs.publish>>[3]) => {
      if (mode === "publish") throw failure;
      return target.publish!(parent, name, (async function* () {
        for await (const bytes of source) {
          chunks++; assert.ok(bytes.length <= 16384);
          if (mode === "cancel") controller.abort(failure);
          yield bytes;
        }
      })(), options);
    };
    const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
  }});
  const operation = runSofficeFileCli(["--convert-to", "odt", "/source.docx"], {filesystem, signal: controller.signal,
    limits: mode === "input limit" ? {maxInputBytes: 10} : mode === "output limit" ? {maxOutputBytes: 100} : {},
    stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(decode(bytes));}}
  });
  if (mode === "success") {
    assert.equal((await operation).exitCode, 0);
    assert.ok(chunks > 0);
    verify(await readFuseFile(fs, "/source.odt"), true);
  } else {
    await assert.rejects(operation, error => mode === "input limit" || mode === "output limit" ? error instanceof RangeError : error === failure);
    assert.deepEqual(await readFuseFile(fs, "/source.odt"), saved);
  }
  assert.deepEqual(await readFuseFile(fs, "/source.docx"), source);
  if (mode === "storage" || mode === "success") assert.ok(created > 0);
  assert.equal(closed, created);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  await fs.destroy();
});

it("retains list identity, nested restarts, overrides and paragraph controls", async () => {
  const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const paragraph = (label: string, id?: number, level = 0, properties = "") => `<w:p><w:pPr>${id === undefined ? "" : `<w:numPr><w:ilvl w:val="${level}"/><w:numId w:val="${id}"/></w:numPr>`}${properties}</w:pPr><w:r><w:rPr><w:b/></w:rPr><w:t>${label}</w:t></w:r></w:p>`;
  const source = createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="${w}"><w:body>${paragraph("Before")}${paragraph("First", 1, 0, '<w:keepNext/><w:keepLines/><w:spacing w:before="120" w:after="80"/>')}${paragraph("Nested", 1, 1)}${paragraph("Second", 1)}${paragraph("Restart nested", 1, 1)}${paragraph("Between")}${paragraph("Continued", 1)}${paragraph("Override", 2)}${paragraph("After")}</w:body></w:document>`),
    "word/numbering.xml": encode(`<w:numbering xmlns:w="${w}"><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:start w:val="27"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/><w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr></w:lvl><w:lvl w:ilvl="1"><w:start w:val="3"/><w:numFmt w:val="lowerRoman"/><w:lvlText w:val="(%2)"/><w:suff w:val="space"/><w:pPr><w:ind w:left="1080" w:hanging="360"/></w:pPr></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="0"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="7"/></w:lvlOverride></w:num></w:numbering>`)
  });
  const files = new Map([["/source.docx", source]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const content = inspect(files.get("/source.odt")!), body = content.find(node => node.localName === "text")!;
  assert.deepEqual(body.children.map(node => node.localName), ["p", "list", "p", "list", "p"]);
  assert.deepEqual(content.filter(node => node.localName === "p").map(text), ["Before", "First", "Nested", "Second", "Restart nested", "Between", "Continued", "Override", "After"]);
  const list = body.children[1]!, continued = body.children[3]!, override = continued.children[1]!;
  assert.equal(attr(continued, "continue-list"), attr(list, "id"));
  assert.equal(attr(continued.children[0]!, "start-value"), undefined);
  assert.equal(override.localName, "list-item");
  assert.equal(attr(override, "start-value"), "7");
  const nested = list.children.map(item => item.children.find(node => node.localName === "list")!);
  assert.equal(nested.length, 2);
  for (const child of nested) {
    const style = content.find(node => node.localName === "list-style" && attr(node, "name") === attr(child, "style-name"))!.children.find(node => attr(node, "level") === "2")!;
    assert.equal(attr(style, "level"), "2");
    assert.equal(attr(style, "num-format"), "i");
    assert.equal(attr(style, "num-prefix"), "(");
    assert.equal(attr(style, "num-suffix"), ")");
    assert.equal(attr(child.children[0]!, "start-value"), "3", "nested counters restart under the next parent");
    assert.equal(attr([...elements(style)].find(node => node.localName === "list-level-label-alignment")!, "label-followed-by"), "space");
  }
  const first = list.children[0]!.children[0]!;
  const properties = content.find(node => node.localName === "style" && attr(node, "name") === attr(first, "style-name"))!.children[0]!;
  assert.equal(attr(properties, "keep-with-next"), "always");
  assert.equal(attr(properties, "keep-together"), "always");
  assert.equal(attr(properties, "margin-top"), "6pt");
  assert.equal(attr(properties, "margin-bottom"), "4pt");
  assert.ok(content.some(node => attr(node, "font-weight") === "bold"));
});


it("keeps Unicode bullet definitions, label formatting, nesting and surrounding text", async () => {
  const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const paragraph = (label: string, level?: number) => `<w:p><w:pPr>${level === undefined ? "" : `<w:numPr><w:ilvl w:val="${level}"/><w:numId w:val="1"/></w:numPr>`}</w:pPr><w:r><w:t>${label}</w:t></w:r></w:p>`;
  const source = createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="${w}"><w:body>${paragraph("Before")}${paragraph("First", 0)}${paragraph("Nested", 1)}${paragraph("Second", 0)}${paragraph("Between")}${paragraph("Third", 0)}${paragraph("After")}</w:body></w:document>`),
    "word/numbering.xml": encode(`<w:numbering xmlns:w="${w}"><w:abstractNum w:abstractNumId="0">${["•", "▪"].map((bullet, level) => `<w:lvl w:ilvl="${level}"><w:numFmt w:val="bullet"/><w:lvlText w:val="${bullet}"/><w:suff w:val="${level ? "nothing" : "tab"}"/><w:pPr><w:ind w:left="${720 * (level + 1)}" w:hanging="360"/></w:pPr><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:b/><w:i/><w:sz w:val="28"/><w:color w:val="204080"/></w:rPr></w:lvl>`).join("")}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>`)
  });
  const files = new Map([["/source.docx", source]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const content = inspect(files.get("/source.odt")!), body = content.find(node => node.localName === "text")!;
  assert.deepEqual(body.children.map(node => node.localName), ["p", "list", "p", "list", "p"]);
  assert.deepEqual(content.filter(node => node.localName === "p").map(text), ["Before", "First", "Nested", "Second", "Between", "Third", "After"]);
  assert.deepEqual(body.children[1]!.children.map(node => node.localName), ["list-item", "list-item"]);
  assert.equal(body.children[1]!.children[0]!.children[1]!.localName, "list");
  const levels = content.filter(node => node.localName === "list-level-style-bullet");
  assert.deepEqual(levels.map(node => attr(node, "bullet-char")), ["•", "▪", "•"]);
  assert.deepEqual(levels.map(node => attr(node, "level")), ["1", "2", "1"]);
  assert.ok(!content.some(node => attr(node, "start-value") || attr(node, "continue-list")));
  for (const level of levels) {
    const marker = content.find(node => node.localName === "style" && attr(node, "name") === attr(level, "style-name"))!.children[0]!;
    assert.equal(attr(marker, "font-family"), "Arial");
    assert.equal(attr(marker, "font-size"), "14pt");
    assert.equal(attr(marker, "font-weight"), "bold");
    assert.equal(attr(marker, "font-style"), "italic");
    assert.equal(attr(marker, "color")?.toLowerCase(), "#204080");
    const alignment = [...elements(level)].find(node => node.localName === "list-level-label-alignment")!;
    assert.equal(attr(alignment, "label-followed-by"), attr(level, "level") === "1" ? "listtab" : "nothing");
  }
});

for (const format of ["bullet", "decimal"]) it(`resolves ${format} label formatting independently of inline styles`, async () => {
  const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const controls = [
    ["", {}],
    ['<w:sz w:val="16"/>', {"font-size": "8pt"}],
    ['<w:sz w:val="36"/>', {"font-size": "18pt"}],
    ["<w:b/>", {"font-weight": "bold"}],
    ["<w:i/>", {"font-style": "italic"}],
    ['<w:color w:val="FF0000"/>', {color: "#FF0000"}],
    ['<w:rFonts w:ascii="Courier New" w:hAnsi="Courier New"/>', {"font-family": "Liberation Mono"}]
  ] as const;
  const input = createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="${w}"><w:body>${controls.map((_, index) => `<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="${index + 1}"/></w:numPr></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/><w:b w:val="0"/><w:i w:val="0"/><w:color w:val="0000FF"/></w:rPr><w:t>Item ${index}</w:t></w:r></w:p>`).join("")}</w:body></w:document>`),
    "word/numbering.xml": encode(`<w:numbering xmlns:w="${w}">${controls.map(([properties], index) => `<w:abstractNum w:abstractNumId="${index}"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="${format}"/><w:lvlText w:val="${format === "bullet" ? "•" : "%1."}"/><w:rPr>${properties}</w:rPr></w:lvl></w:abstractNum><w:num w:numId="${index + 1}"><w:abstractNumId w:val="${index}"/></w:num>`).join("")}</w:numbering>`)
  });
  const original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(input, original);
  const content = inspect(files.get("/source.odt")!);
  const levels = content.filter(node => node.localName.startsWith("list-level-style-"));
  assert.equal(levels.length, controls.length);
  for (const [index, level] of levels.entries()) {
    const marker = content.find(node => node.localName === "style" && attr(node, "name") === attr(level, "style-name"))!;
    assert.equal(attr(marker, "family"), "text");
    for (const [name, value] of Object.entries(controls[index]![1])) assert.equal(attr(marker.children[0]!, name), value);
  }
  const spans = content.filter(node => node.localName === "span");
  assert.deepEqual(spans.map(text), controls.map((_, index) => `Item ${index}`));
  for (const span of spans) {
    const properties = content.find(node => node.localName === "style" && attr(node, "name") === attr(span, "style-name"))!.children[0]!;
    for (const [name, value] of Object.entries({"font-size": "12pt", "font-family": "Arial", "font-weight": "normal", "font-style": "normal", color: "#0000ff"})) assert.equal(attr(properties, name), value);
  }
});
