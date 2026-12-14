import assert from "node:assert/strict";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.localName === "line-break") return "\n";
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
const paragraph = (spacing: string, style = "") => `<w:p><w:pPr>${style ? `<w:pStyle w:val="${style}"/>` : ""}<w:spacing w:before="120" w:after="240" ${spacing}/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="22"/></w:rPr><w:t>Alpha</w:t><w:br/><w:t>Beta</w:t></w:r></w:p>`;
function source(body: string, styles = "") {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns}><w:body>${body}<w:sectPr/></w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles ${ns}>${styles}</w:styles>`)
  });
}
function inspect(output: Uint8Array, expected: (string | undefined)[], minimum: (string | undefined)[] = []) {
  const parts = readZipArchiveEntries(output);
  const content = [...elements(parseXml(decode(parts.get("content.xml")), {retainContent: true}))];
  const paragraphs = content.filter(node => node.localName === "p");
  assert.equal(paragraphs.length, expected.length);
  for (const [index, p] of paragraphs.entries()) {
    assert.equal(text(p), "Alpha\nBeta");
    assert.equal([...elements(p)].filter(node => node.localName === "line-break").length, 1);
    const style = content.find(node => node.localName === "style" && attr(node, "name") === attr(p, "style-name"))!;
    const properties = style.children.find(node => node.localName === "paragraph-properties")!;
    assert.equal(attr(properties, "line-height"), expected[index], `paragraph ${index}`);
    assert.equal(attr(properties, "line-height-at-least"), minimum[index]);
    assert.equal(attr(properties, "margin-top"), "6pt");
    assert.equal(attr(properties, "margin-bottom"), "12pt");
    for (const span of [...elements(p)].filter(node => node.localName === "span")) {
      const run = content.find(node => node.localName === "style" && attr(node, "name") === attr(span, "style-name"))!;
      const font = run.children.find(node => node.localName === "text-properties")!;
      assert.equal(attr(font, "font-family"), "Arial");
      assert.equal(attr(font, "font-size"), "11pt");
    }
  }
}

// Recorded @matbee/libreoffice-converter 2.7.2 WASM DOCX-to-ODT output.
// 362 -> 151% distinguishes Writer's intermediate mm100 rounding from
// simply truncating the twip ratio (150%). XML attribute order is immaterial.
for (const [line, percent] of [[120, 50], [121, 50], [122, 50], [180, 75], [239, 99], [240, 100], [242, 100], [277, 115], [285, 118], [362, 151], [479, 199], [480, 200]]) {
  it(`exports body proportional spacing ${line} as Writer's ${percent}%`, async () => {
    const input = source(paragraph(`w:line="${line}" w:lineRule="auto"`) + paragraph(`w:lineRule="auto" w:line="${line}"`));
    const original = input.slice(), files = new Map([["/source.docx", input]]);
    const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    inspect(files.get("/source.odt")!, [`${percent}%`, `${percent}%`]);
    assert.deepEqual(input, original);
  });
}

it("converts effective inherited body spacing and direct overrides, preserving exact/minimum units", async () => {
  const styles = '<w:docDefaults><w:pPrDefault><w:pPr><w:spacing w:line="239" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>' +
    '<w:style w:type="paragraph" w:styleId="Base"><w:pPr><w:spacing w:line="362" w:lineRule="auto"/></w:pPr></w:style>' +
    '<w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Base"/></w:style>';
  const input = source(paragraph("") + paragraph("", "Child") + paragraph('w:line="285"', "Child") +
    paragraph('w:line="240" w:lineRule="auto"', "Child") + paragraph('w:line="362" w:lineRule="exact"') + paragraph('w:line="362" w:lineRule="atLeast"'), styles);
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  inspect(files.get("/source.odt")!, ["99%", "151%", "118%", "100%", "18.1pt", undefined], [undefined, undefined, undefined, undefined, undefined, "18.1pt"]);
});

for (const mode of ["file", "command", "input limit", "output limit", "cancel", "storage", "cancel storage"] as const) it(`keeps body spacing conversion bounded and atomic (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = source(paragraph('w:line="362" w:lineRule="auto"')), saved = encode("previous ODT");
  const scratch = new Set<unknown>();
  let opened = 0, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes('fo:line-height="')) {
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
      inspect(await readFuseFile(backing, "/source.odt"), ["151%"]);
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
