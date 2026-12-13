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
function inspect(output: Uint8Array) {
  const parts = readZipArchiveEntries(output);
  const nodes = [...elements(parseXml(decode(parts.get("content.xml")), {retainContent: true}))];
  const styles = [...nodes, ...elements(parseXml(decode(parts.get("styles.xml"))))];
  const runs: {text: string; weight: string}[] = [];
  function text(node: XmlElement, weight = "normal"): void {
    const name = attr(node, "style-name");
    if (name) {
      const style = styles.find(style => style.localName === "style" && attr(style, "name") === name);
      assert.ok(style, name);
      const properties = style.children.find(child => child.localName === "text-properties");
      weight = properties && attr(properties, "font-weight") || weight;
    }
    const append = (value: string) => {
      if (runs.at(-1)?.weight === weight) runs.at(-1)!.text += value;
      else runs.push({text: value, weight});
    };
    if (node.localName === "s") append(" ".repeat(Number(attr(node, "c") ?? 1)));
    else if (node.localName === "tab") append("\t");
    else if (node.localName === "line-break") append("\n");
    else for (const part of node.content) {
      if (part.kind === "element") text(part, weight);
      else if (part.kind === "text") append(part.text);
    }
  }
  for (const paragraph of nodes.filter(node => node.localName === "h" || node.localName === "p")) text(paragraph);
  return {runs, levels: nodes.filter(node => node.localName === "h").map(node => attr(node, "outline-level"))};
}

// Recorded @matbee/libreoffice-converter 2.7.2 WASM exports retain regular
// heading text unless bold is authored; the supplied DOCX bytes are unchanged.
for (const name of ["heading1", "heading2", "heading3", "heading2-explicit-plain", "heading2-explicit-bold", "plain"])
it(`retains authored weight in ODT for ${name}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-headings/${name}.docx`, import.meta.url))), original = input.slice();
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(input, original);
  const level = name === "plain" ? undefined : name[7];
  assert.deepEqual(inspect(files.get("/source.odt")!), {
    levels: level ? [level] : [],
    runs: [{text: level ? `Level ${level} heading` : "Mix Ab12", weight: name.endsWith("-bold") ? "bold" : "normal"}]
  });
});

for (const route of ["async", "file", "command"] as const) it(`retains inherited and overridden heading weight with surrounding text (${route})`, async () => {
  const run = (text: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
  const input = createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>${run("Before ")}${run("bold ", "<w:b/>")}</w:p><w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr>${run("Inherited ")}${run("Reset ", '<w:b w:val="0"/>')}${run("Explicit ", "<w:b/>")}${run("Italic ", '<w:b w:val="0"/><w:i/>')}</w:p><w:p><w:pPr><w:pStyle w:val="Heading3"/></w:pPr>${run("Normal ")}${run("Bold ", "<w:b/>")}${run("Normal again ")}</w:p><w:p>${run("After")}</w:p></w:body></w:document>`),
    "word/styles.xml": encode('<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="paragraph" w:styleId="Base"><w:rPr><w:b/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Heading2"><w:basedOn w:val="Base"/><w:pPr><w:outlineLvl w:val="1"/></w:pPr></w:style><w:style w:type="paragraph" w:styleId="Heading3"><w:pPr><w:outlineLvl w:val="2"/></w:pPr><w:rPr><w:b w:val="0"/></w:rPr></w:style></w:styles>')
  });
  const original = input.slice(), fs = createMemoryFuseFileSystem(), files = new Map([["/source.docx", input]]);
  await writeFuseFile(fs, "/source.docx", input); await writeFuseFile(fs, "/source.odt", encode("previous"));
  const args = ["--headless", "--convert-to", "odt:writer8", "/source.docx"];
  const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}};
  try {
    const result = route === "async" ? await runSofficeCli(args, files) : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr
    });
    assert.equal(result.exitCode, 0);
    assert.deepEqual(route === "async" ? input : await readFuseFile(fs, "/source.docx"), original);
    assert.deepEqual(inspect(route === "async" ? files.get("/source.odt")! : await readFuseFile(fs, "/source.odt")), {
      levels: ["2", "3"], runs: [
        {text: "Before ", weight: "normal"}, {text: "bold Inherited ", weight: "bold"}, {text: "Reset ", weight: "normal"},
        {text: "Explicit ", weight: "bold"}, {text: "Italic Normal ", weight: "normal"}, {text: "Bold ", weight: "bold"}, {text: "Normal again After", weight: "normal"}
      ]
    });
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await fs.destroy();}
});
