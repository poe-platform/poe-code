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
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
const run = (value: string) => `<w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">${value}</w:t></w:r>`;
function source(instruction = "PAGE \\* ROMAN", complex = false) {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const field = complex ? `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>${instruction}</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${run("99")}<w:r><w:fldChar w:fldCharType="end"/></w:r>` : `<w:fldSimple w:instr="${instruction}">${run("99")}</w:fldSimple>`;
  const story = `<w:p>${run("Page: ")}${field}${run(" end")}</w:p>`;
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p>${run("First page")}</w:p><w:p><w:r><w:br w:type="page"/></w:r>${run("Second page")}</w:p><w:sectPr><w:headerReference w:type="default" r:id="header"/><w:footerReference w:type="default" r:id="footer"/></w:sectPr></w:body></w:document>`),
    "word/_rels/document.xml.rels": encode(`<Relationships>${["header", "footer"].map(kind => `<Relationship Id="${kind}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}" Target="${kind}.xml"/>`).join("")}</Relationships>`),
    "word/header.xml": encode(`<w:hdr ${ns}>${story}</w:hdr>`),
    "word/footer.xml": encode(`<w:ftr ${ns}>${story}</w:ftr>`)
  });
}
function inspect(output: Uint8Array, format: string | undefined, complex = false) {
  const parts = readZipArchiveEntries(output);
  const content = [...elements(parseXml(decode(parts.get("content.xml")), {retainContent: true}))];
  assert.ok(content.some(node => node.localName === "p" && text(node).includes("First page")));
  assert.ok(content.some(node => node.localName === "p" && text(node).includes("Second page")));
  assert.ok(content.some(node => node.localName === "paragraph-properties" && attr(node, "break-before") === "page"));
  const styles = [...elements(parseXml(decode(parts.get("styles.xml")), {retainContent: true}))];
  for (const kind of ["header", "footer"]) {
    const story = styles.find(node => node.localName === kind)!;
    const fields = [...elements(story)].filter(node => node.localName === "page-number");
    assert.equal(fields.length, 1);
    assert.equal(attr(fields[0]!, "select-page"), "current");
    assert.equal(attr(fields[0]!, "num-format"), format);
    assert.equal(text(story), "Page: 1 end");
    for (const span of [...elements(story)].filter(node => node.localName === "span")) {
      const style = styles.find(node => node.localName === "style" && attr(node, "name") === attr(span, "style-name"))!;
      const field = span.children.includes(fields[0]!);
      assert.equal(attr(style.children[0]!, "font-weight"), field && complex ? undefined : "bold");
      if (field) assert.equal(attr(style.children[0]!, "font-style"), "normal");
    }
  }
}

// Recorded LibreOffice WASM 2.7.2: Roman PAGE fields retain I/i num-format;
// MERGEFORMAT first keeps section numbering, as in the existing DOCX parser.
for (const complex of [false, true]) for (const format of ["ROMAN", "roman", ""]) for (const order of ["plain", "suffix", "prefix"]) it(`preserves live story page numbering (${complex ? "complex" : "simple"}, ${format || "decimal"}, ${order})`, async () => {
  const numbering = format ? ` \\* ${format}` : "";
  const instruction = `PAGE${order === "prefix" ? " \\* MERGEFORMAT" : ""}${numbering}${order === "suffix" ? " \\* MERGEFORMAT" : ""}`;
  const input = source(instruction, complex), original = input.slice();
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  inspect(files.get("/source.odt")!, format && order !== "prefix" ? format === "ROMAN" ? "I" : "i" : undefined, complex);
  assert.deepEqual(input, original);
});

for (const mode of ["file", "command", "input limit", "output limit", "cancel", "storage", "cancel storage"] as const) it(`retains story page numbering with bounded IO and atomic output (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = source();
  const saved = encode("previous ODT"), scratch = new Set<unknown>();
  let opened = 0, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes("<text:page-number ")) {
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
      inspect(await readFuseFile(backing, "/source.odt"), "I");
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
