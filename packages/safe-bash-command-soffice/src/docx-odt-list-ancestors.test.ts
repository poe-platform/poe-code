import assert from "node:assert/strict";
import {it} from "node:test";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const escape = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
function document(middle = "lowerLetter", start = 1, last = "lowerRoman", prefix = "", suffix = ".", separators = [".", "."], legal: (string | undefined)[] = []) {
  const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const paragraphs = [0, 1, 2, 2, 1, 0].map((level, index) => `<w:p><w:pPr><w:numPr><w:ilvl w:val="${level}"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>Item ${index + 1}</w:t></w:r></w:p>`).join("");
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="${w}"><w:body>${paragraphs}</w:body></w:document>`),
    "word/numbering.xml": encode(`<w:numbering xmlns:w="${w}"><w:abstractNum w:abstractNumId="1">${["decimal", middle, last].map((format, level) => `<w:lvl w:ilvl="${level}"><w:start w:val="${start}"/><w:numFmt w:val="${format}"/>${legal[level] === undefined ? "" : `<w:isLgl w:val="${legal[level]}"/>`}<w:lvlText w:val="${escape(prefix + ["%1", "%2", "%3"].slice(0, level + 1).map((token, index) => (index ? separators[index - 1] : "") + token).join("") + suffix)}"/><w:suff w:val="space"/><w:pPr><w:ind w:left="${720 * (level + 1)}" w:hanging="360"/></w:pPr></w:lvl>`).join("")}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num></w:numbering>`)
  });
}
function verify(output: Uint8Array, middle = "a", start = 1, last = "i", prefix = "", suffix = ".", separators = [".", "."], legal: boolean[] = []) {
  const parts = readZipArchiveEntries(output);
  const nodes = [...elements(parseXml(decode(parts.get("content.xml")), {retainContent: true}))];
  const styles = nodes.filter(node => node.localName === "list-style");
  const lists = nodes.filter(node => node.localName === "list");
  assert.equal(lists.length, 3);
  assert.equal(styles.length, 1);
  for (const list of lists) {
    const style = styles.find(style => attr(style, "name") === attr(list, "style-name"))!;
    assert.deepEqual(style.children.map(level => [attr(level, "level"), attr(level, "num-format")]),
      ["1", middle, last].map((format, level) => [String(level + 1), format]));
    for (const [level, definition] of style.children.entries()) {
      assert.equal(attr(definition, "num-list-format"), prefix + ["%1%", "%2%", "%3%"].slice(0, level + 1).map((token, index) => (index ? separators[index - 1] : "") + token).join("") + suffix);
      assert.equal(attr(definition, "num-prefix"), prefix);
      assert.equal(attr(definition, "num-suffix"), suffix);
      assert.equal(attr(definition, "start-value"), String(start));
      assert.equal(attr(definition, "is-legal"), legal[level] ? "true" : undefined);
      assert.equal(attr(definition, "display-levels"), String(level + 1));
      assert.equal(attr(definition, "num-letter-sync"), attr(definition, "num-format") === "a" ? "true" : undefined);
      const alignment = [...elements(definition)].find(node => node.localName === "list-level-label-alignment")!;
      assert.equal(attr(alignment, "margin-left"), `${36 * (level + 1)}pt`);
      assert.equal(attr(alignment, "label-followed-by"), "space");
      assert.equal(attr(alignment, "text-indent"), "-18pt");
    }
    assert.equal(attr(list.children[0]!, "start-value"), String(start));
    assert.equal(list.children.length, 2);
  }
  // Labels remain editable numbering, never duplicated as paragraph text.
  const text = (node: XmlElement): string => node.localName === "s" ? " " : node.content.map(part => part.kind === "text" ? part.text : part.kind === "element" ? text(part) : "").join("");
  assert.deepEqual(nodes.filter(node => node.localName === "p").map(text), ["Item 1", "Item 2", "Item 3", "Item 4", "Item 5", "Item 6"]);
}

// Recorded LibreOffice WASM 2.7.2 controls: 1.a.i., 2.b.ii., 27.aa.xxvii.;
// upperRoman middles use I/II/XXVII and decimal controls use 1/2/27.
for (const [middle, format] of [["lowerLetter", "a"], ["upperRoman", "I"], ["decimal", "1"]]) for (const start of [1, 2, 27]) it(`preserves ancestor formats for ${middle}, start ${start}`, async () => {
  const input = document(middle, start), original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  verify(files.get("/source.odt")!, format, start);
  assert.deepEqual(input, original);
});

it("preserves all-decimal ancestors with explicit prefix and suffix", async () => {
  const files = new Map([["/source.docx", document("decimal", 2, "decimal", "(", ")")]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  verify(files.get("/source.odt")!, "1", 2, "1", "(", ")");
});

// Recorded LibreOffice WASM 2.7.2 uses complete num-list-format templates
// for dot, hyphen, slash, colon, mixed, and word separators.
for (const [name, separators, prefix, suffix] of [
  ["dot", [".", "."], "[", "]"],
  ["hyphen", ["-", "-"], "[", "]"],
  ["slash", ["/", "/"], "[", "]"],
  ["colon", [":", ":"], "[", "]"],
  ["mixed", ["-", "/"], "[", "]"],
  ["words", [" of ", " part "], "[", "]"],
  ["XML-sensitive", [' & <"', "'> & "], '<"[', ']">'],
  ["percent", ["% of ", " part % "], "%[", "]%"]
] satisfies [string, string[], string, string][]) it(`preserves literal ${name} separators in editable multilevel labels`, async () => {
  const input = document("lowerLetter", 1, "lowerRoman", prefix, suffix, separators), original = input.slice();
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  verify(files.get("/source.odt")!, "a", 1, "i", prefix, suffix, separators);
  assert.deepEqual(input, original);
});

// Recorded LibreOffice WASM 2.7.2 sets loext:is-legal only on enabled levels.
// Explicit false/off controls follow OOXML rather than the reference's toggle bug.
for (const flags of [[], [undefined, undefined, "1"], [undefined, "1"], [undefined, "1", "1"],
  [undefined, "0", "false"], [undefined, "off", "0"], [undefined, "true", "on"], [undefined, "", ""]])
it(`retains legal numbering on its own level: ${JSON.stringify(flags)}`, async () => {
  const input = document("lowerLetter", 2, "lowerRoman", "", ".", [".", "."], flags), original = input.slice();
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  verify(files.get("/source.odt")!, "a", 2, "i", "", ".", [".", "."], flags.map(flag => flag !== undefined && ["", "1", "true", "on"].includes(flag)));
  assert.deepEqual(input, original);
});

it("retains legal numbering inside table cells", async () => {
  const parts = Object.fromEntries(readZipArchiveEntries(document("lowerLetter", 2, "lowerRoman", "", ".", [".", "."], [undefined, undefined, "1"])));
  parts["word/document.xml"] = encode(decode(parts["word/document.xml"]).replace("<w:body>", '<w:body><w:tbl><w:tblGrid><w:gridCol w:w="9000"/></w:tblGrid><w:tr><w:tc>').replace("</w:body>", "</w:tc></w:tr></w:tbl></w:body>"));
  const files = new Map([["/source.docx", createStoredZipArchive(parts)]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  verify(files.get("/source.odt")!, "a", 2, "i", "", ".", [".", "."], [false, false, true]);
});

for (const mode of ["file", "command", "input limit", "output limit", "cancel", "storage", "cancel storage"] as const) it(`keeps ancestor definitions bounded and publication atomic (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = document("lowerLetter", 1, "lowerRoman", "[", "]", ["-", "/"], [undefined, "1", "1"]), saved = encode("previous ODT"), scratch = new Set<unknown>();
  let opened = 0, diagnostic = "", definitions = 0;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes('text:list-level-style-number text:level="3"')) {
      definitions++;
      if (mode === "storage") throw failure;
      if (mode === "cancel storage") controller.abort(failure);
    }
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); opened++; return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (mode === "cancel") controller.abort(failure); return backing.publish!(...args);}
  };
  try {
    await writeFuseFile(backing, "/source.docx", input); await writeFuseFile(backing, "/source.odt", saved);
    const args = ["--headless", "--convert-to", "odt:writer8", "/source.docx"];
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}};
    const pending = mode === "command" ? createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""), ...io}) : runSofficeFileCli(args, {
      filesystem: fs, limits: mode === "input limit" ? {maxInputBytes: 10} : mode === "output limit" ? {maxOutputBytes: 100} : {}, signal: controller.signal, ...io
    });
    if (mode === "file" || mode === "command") {
      assert.equal((await pending).exitCode, 0, diagnostic);
      verify(await readFuseFile(backing, "/source.odt"), "a", 1, "i", "[", "]", ["-", "/"], [false, true, true]);
    } else {
      if (mode === "storage") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes("conversion failed: storage"), diagnostic);}
      else await assert.rejects(async () => await pending, error => mode === "cancel" || mode === "cancel storage" ? error === failure : error instanceof RangeError);
      assert.deepEqual(await readFuseFile(backing, "/source.odt"), saved);
    }
    if (mode !== "input limit") {assert.ok(opened > 0); assert.ok(definitions > 0);}
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await backing.destroy();}
});
