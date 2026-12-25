import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";

const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.localName === "s") return " ".repeat(Number(attr(node, "c") ?? 1));
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}

// LibreOffice WASM 2.7.2 ODT rereads: unstyled note links match navy/single,
// authored black/none stays plain, and body links remain black without underline.
// Fixtures omit unused style definitions to keep the conversion regressions small.
for (const kind of ["footnote", "endnote", "body"]) for (const mode of kind === "body" ? ["default"] : ["default", "black-none", "blue-single"])
it(`preserves ${kind} hyperlink appearance and ownership: ${mode}`, async () => {
  const name = kind === "body" ? "body" : `${kind}-${mode}`;
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-note-link-defaults/${name}.docx`, import.meta.url)));
  const original = input.slice(), fs = createMemoryFuseFileSystem(), files = new Map([["/source.docx", input]]);
  const args = ["--headless", "--convert-to", "odt", "/source.docx"];
  const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}};
  await writeFuseFile(fs, "/source.docx", input);
  // Exercise each public entry point without repeating the formatting matrix.
  const result = mode === "black-none" ? await runSofficeCli(args, files)
    : mode === "blue-single" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
  assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : "");
  const output = mode === "black-none" ? files.get("/source.odt")! : await readFuseFile(fs, "/source.odt");
  const parts = readZipArchiveEntries(output);
  const nodes = ["content.xml", "styles.xml"].flatMap(name => [...elements(parseXml(decode(parts.get(name)), {retainContent: true}))]);
  const links = nodes.filter(node => node.localName === "a");
  assert.deepEqual(links.map(link => [text(link), attr(link, "href")]), [["Open reference", "https://example.com/reference"]]);
  const note = nodes.find(node => node.localName === "note");
  if (kind === "body") assert.equal(note, undefined);
  else {
    assert.ok(note);
    assert.equal(attr(note, "note-class"), kind);
    assert.ok(attr(note, "id"));
    assert.equal(text(note.children.find(node => node.localName === "note-citation")!), "1");
    const body = note.children.find(node => node.localName === "note-body")!;
    assert.equal(text(body), " Note before Open reference Note after");
    assert.ok([...elements(body)].includes(links[0]!));
  }
  const properties = nodes.find(node => node.localName === "style" && attr(node, "name") === attr(links[0]!.children[0]!, "style-name"))!.children[0]!;
  const plain = mode === "black-none" || kind === "body";
  assert.equal(attr(properties, "color") ?? "#000000", plain ? "#000000" : "#000080");
  assert.equal(attr(properties, "text-underline-style") ?? "none", plain ? "none" : "solid");
  if (!plain) assert.equal(attr(properties, "text-underline-type"), "single");
  assert.deepEqual(mode === "black-none" ? files.get("/source.docx") : await readFuseFile(fs, "/source.docx"), original);
  assert.deepEqual(mode === "black-none" ? [...files.keys()].sort() : (await readFuseDirectory(fs, "/")).map(entry => "/" + decode(entry.name)).sort(), ["/source.docx", "/source.odt"]);
  await fs.destroy();
});

for (const kind of ["footnote", "endnote"]) it(`keeps ${kind} link defaults below authored styles and scoped to the link`, async () => {
  const runs = [
    ["default", "", "#000080", "solid"],
    ["color", '<w:color w:val="000000"/>', "#000000", "solid"],
    ["underline", '<w:u w:val="none"/>', "#000080", "none"],
    ["style", '<w:rStyle w:val="PlainChild"/>', "#000000", "none"],
    ["direct", '<w:rStyle w:val="PlainChild"/><w:color w:val="123456"/><w:u w:val="double"/>', "#123456", "solid"]
  ];
  const input = createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:${kind}Reference w:id="1"/></w:r></w:p></w:body></w:document>`,
    "word/_rels/document.xml.rels": `<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}s" Target="${kind}s.xml"/><Relationship Id="styles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`,
    "word/styles.xml": '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="character" w:styleId="Plain"><w:name w:val="Plain"/><w:rPr><w:color w:val="000000"/><w:u w:val="none"/></w:rPr></w:style><w:style w:type="character" w:styleId="PlainChild"><w:name w:val="Plain Child"/><w:basedOn w:val="Plain"/></w:style></w:styles>',
    [`word/_rels/${kind}s.xml.rels`]: '<Relationships><Relationship Id="link" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.com/reference" TargetMode="External"/></Relationships>',
    [`word/${kind}s.xml`]: `<w:${kind}s xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:${kind} w:id="1"><w:p><w:r><w:${kind}Ref/></w:r><w:r><w:t>Before</w:t></w:r><w:hyperlink r:id="link">${runs.map(([label, properties]) => `<w:r><w:rPr>${properties}</w:rPr><w:t>${label}</w:t></w:r>`).join("")}</w:hyperlink><w:r><w:t>After</w:t></w:r></w:p></w:${kind}></w:${kind}s>`
  }).map(([path, xml]) => [path, new TextEncoder().encode(xml)])));
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const parts = readZipArchiveEntries(files.get("/source.odt")!);
  const nodes = ["content.xml", "styles.xml"].flatMap(name => [...elements(parseXml(decode(parts.get(name)), {retainContent: true}))]);
  const body = nodes.find(node => node.localName === "note-body")!;
  assert.equal(text(body), "BeforedefaultcolorunderlinestyledirectAfter");
  for (const [label, , color, underline] of [...runs, ["Before", "", "#000000", "none"], ["After", "", "#000000", "none"]]) {
    const spans = [...elements(body)].filter(node => node.localName === "span" && text(node) === label).reverse();
    assert.ok(spans.length, `missing text span for ${label}`);
    const properties = new Map<string, string>();
    for (const span of spans) {
      let name = attr(span, "style-name");
      while (name) {
        const style = nodes.find(node => node.localName === "style" && attr(node, "name") === name);
        assert.ok(style, `missing style ${name} for ${label}`);
        for (const property of style.children.find(node => node.localName === "text-properties")?.attributes ?? [])
          if (!properties.has(property.localName)) properties.set(property.localName, property.value);
        name = attr(style, "parent-style-name");
      }
    }
    assert.equal(properties.get("color") ?? "#000000", color, label);
    assert.equal(properties.get("text-underline-style") ?? "none", underline, label);
    if (label === "direct") assert.equal(properties.get("text-underline-type"), "double");
  }
});
