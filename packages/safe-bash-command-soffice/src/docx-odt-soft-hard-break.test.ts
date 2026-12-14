import assert from "node:assert/strict";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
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
function source(tokens: readonly string[]) {
  const runs = tokens.map(token => token === "column" || token === "page" ? `<w:br w:type="${token}"/>`
    : token === "LINE" ? "<w:br/>" : token === "TAB" ? "<w:tab/>"
    : token === "PARAGRAPH" ? "</w:r></w:p><w:p><w:r>"
    : token === "RUN" ? "</w:r><w:r><w:rPr><w:b/></w:rPr><w:t/></w:r><w:r>"
    : `<w:t xml:space="preserve">${token}</w:t>`).join("");
  return createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="360" w:lineRule="exact"/><w:widowControl w:val="0"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/></w:rPr>${runs}</w:r></w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:left="1800" w:right="1800" w:top="1440" w:bottom="1440"/><w:cols w:num="3" w:space="720"/></w:sectPr></w:body></w:document>`)});
}
function inspect(output: Uint8Array) {
  const nodes = [...elements(parseXml(decode(readZipArchiveEntries(output).get("content.xml")), {retainContent: true}))];
  const section = nodes.find(node => node.localName === "section");
  assert.ok(section, "The body must remain an editable column section");
  return section.children.map(node => {
    const style = nodes.find(style => style.localName === "style" && attr(style, "name") === attr(node, "style-name"))!;
    return [text(node), attr(style.children[0]!, "break-before")];
  });
}

// Recorded LibreOffice WASM 2.7.2 controls: only pending hard breaks before
// a soft line disappear. Content and paragraph boundaries commit hard breaks.
for (const [name, tokens, expected] of [
  ["column-line-column", ["Before", "column", "LINE", "column", "After"], [["Before\n", undefined], ["After", "column"]]],
  ["column-two-lines-column", ["Before", "column", "LINE", "LINE", "column", "After"], [["Before\n\n", undefined], ["After", "column"]]],
  ["page-line-page", ["Before", "page", "LINE", "page", "After"], [["Before\n", undefined], ["After", "page"]]],
  ["column-line-page", ["Before", "column", "LINE", "page", "After"], [["Before\n", undefined], ["After", "page"]]],
  ["page-line-column", ["Before", "page", "LINE", "column", "After"], [["Before\n", undefined], ["After", "column"]]],
  ["line-two-columns", ["Before", "LINE", "column", "column", "After"], [["Before\n", undefined], ["After", "column"]]],
  ["two-columns-line", ["Before", "column", "column", "LINE", "After"], [["Before\nAfter", undefined]]],
  ["leading-column-line-column", ["column", "LINE", "column", "After"], [["\n", undefined], ["After", "column"]]],
  ["trailing-column-line-column", ["Before", "column", "LINE", "column"], [["Before\n", undefined], ["", "column"]]],
  ["line-only", ["Before", "LINE", "After"], [["Before\nAfter", undefined]]],
  ["single-column", ["Before", "column", "After"], [["Before", undefined], ["After", "column"]]],
  ["column-line-text-column", ["Before", "column", "LINE", "Middle", "column", "After"], [["Before\nMiddle", undefined], ["After", "column"]]],
  ["column-tab-column", ["Before", "column", "TAB", "column", "After"], [["Before", undefined], ["\t", "column"], ["After", "column"]]],
  ["column-space-column", ["Before", "column", " ", "column", "After"], [["Before", undefined], [" ", "column"], ["After", "column"]]],
  ["text before line", ["Before", "column", "Middle", "LINE", "After"], [["Before", undefined], ["Middle\nAfter", "column"]]],
  ["tab before line", ["Before", "column", "TAB", "LINE", "After"], [["Before", undefined], ["\t\nAfter", "column"]]],
  ["space before line", ["Before", "column", " ", "LINE", "After"], [["Before", undefined], [" \nAfter", "column"]]],
  ["paragraph before line", ["Before", "column", "PARAGRAPH", "LINE", "After"], [["Before", undefined], ["\nAfter", "column"]]],
  ["empty run before line", ["Before", "column", "RUN", "LINE", "After"], [["Before\nAfter", undefined]]],
  ["mixed hard breaks before line", ["Before", "column", "page", "column", "LINE", "After"], [["Before\nAfter", undefined]]]
] as const) it(`consumes pending hard breaks in order: ${name}`, async () => {
  const input = source(tokens), original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(inspect(files.get("/source.odt")!), expected);
  assert.deepEqual(input, original);
});

for (const mode of ["file", "command", "input limit", "output limit", "cancel", "storage", "cancel storage"] as const) it(`consumes pending hard breaks with bounded IO and atomic output (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = source(["Before", "page", "LINE", "column", "After"]);
  const saved = encode("previous ODT"), scratch = new Set<unknown>();
  let opened = 0, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes('fo:break-before="column"')) {
      if (mode === "storage") throw failure;
      if (mode === "cancel storage") controller.abort(failure);
    }
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {
      const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); opened++; return entry;
    },
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
      if (mode === "cancel") controller.abort(failure);
      return backing.publish!(...args);
    }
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
      assert.deepEqual(inspect(await readFuseFile(backing, "/source.odt")), [["Before\n", undefined], ["After", "column"]]);
    } else {
      if (mode === "storage") {
        assert.equal((await pending).exitCode, 1);
        assert.ok(diagnostic.includes("conversion failed: storage"), diagnostic);
      } else await assert.rejects(async () => await pending, error => mode === "cancel" || mode === "cancel storage" ? error === failure : error instanceof RangeError);
      assert.deepEqual(await readFuseFile(backing, "/source.odt"), saved);
    }
    if (mode !== "input limit") assert.ok(opened > 0);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await backing.destroy();}
});
