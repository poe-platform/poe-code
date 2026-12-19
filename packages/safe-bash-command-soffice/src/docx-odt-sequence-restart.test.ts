import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli} from "./index.js";
import references from "./fixtures/docx-odt-sequence-restart/expected.json" with {type: "json"};
import repeats from "./fixtures/docx-odt-sequence-repeat/expected.json" with {type: "json"};
import formats from "./fixtures/docx-odt-sequence-format/expected.json" with {type: "json"};

const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.name === "text:s") return " ".repeat(Number(attr(node, "text:c") ?? 1));
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}

// Recorded @matbee/libreoffice-converter 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0, LibreOfficeDev 24.8.8.0.0 Emscripten.
// ODT keeps 77/88/99 caches and restart/repeat formulas; actual reference
// ODT-to-PDF rereads evaluate 7/8/9 and 1/1/2 respectively. RTF/DOCX reference
// writers lose these switches, so those routes cannot qualify preservation.
// Explanatory LibreOffice d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1:
// DomainMapper_Impl.cxx FIELD_SEQ and txtflde.cxx FIELD_ID_SEQUENCE.
// Recorded formatted increments keep I/i/A on the same Figure+1 formula and
// original caches. Actual reference ODT-to-PDF gives I/ii/C; DOCX rereads retain
// each ROMAN/roman/ALPHABETIC switch independently.
for (const reference of [...references, ...repeats, ...formats]) it(`preserves the explicit SEQ formula and per-occurrence format: ${reference.name}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-sequence-${reference.name.startsWith("roman-") ? "format" : reference.name.split("-")[0]}/${reference.name}.docx`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), reference.inputSHA256);
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/source.docx", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "odt", "--outdir", "/output", "/source.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.equal(diagnostic, "");
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
    const files = new Map([["/source.docx", input]]);
    const txt = await runSofficeCli(["--convert-to", "txt", "/source.docx"], files);
    assert.equal(txt.exitCode, 0, txt.stderr);
    assert.equal(decode(files.get("/source.txt")), reference.story === "body" ? "Caption 1: 77 End.\nCaption 2: 88 End.\nCaption 3: 99 End.\nBody page two.\n" : "Body page one.\nBody page two.\n");
    const entries = readZipArchiveEntries(await readFuseFile(fs, "/output/source.odt"));
    const root = parseXml(decode(entries.get(reference.story === "body" ? "content.xml" : "styles.xml")), {retainContent: true});
    const nodes = [...elements(root)], container = nodes.find(node => node.name === (reference.story === "body" ? "office:text" : `style:${reference.story}`))!;
    const fields = [...elements(container)].filter(node => node.name === "text:sequence");
    assert.deepEqual(fields.map(node => ({name: attr(node, "text:name"), formula: attr(node, "text:formula"), format: attr(node, "style:num-format"), cache: text(node)})), reference.fields);
    assert.equal(attr(root, "xmlns:ooow"), "http://openoffice.org/2004/writer");
    assert.equal(text(container), "Caption 1: 77 End.Caption 2: 88 End.Caption 3: 99 End." + (reference.story === "body" ? "Body page two." : ""));
    assert.deepEqual([...elements(container)].filter(node => node.name === "text:sequence-decl").map(node => attr(node, "text:name")), ["Figure"]);
    for (const field of fields) {
      assert.equal(field.children.length, 0, "Writer imports cached values as direct character data");
      const span = nodes.find(node => node.children.includes(field))!;
      const style = nodes.find(node => node.name === "style:style" && attr(node, "style:name") === attr(span, "text:style-name"))!;
      const properties = style.children.find(node => node.name === "style:text-properties")!;
      assert.equal(attr(properties, "fo:font-family"), "Arial");
      assert.equal(attr(properties, "fo:font-size"), "12pt");
    }
  } finally {await fs.destroy();}
});
