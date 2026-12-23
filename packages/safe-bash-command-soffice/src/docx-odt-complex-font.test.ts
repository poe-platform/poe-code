import assert from "node:assert/strict";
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
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
function document(runs: string, styles = ""): Uint8Array {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns}><w:body><w:p><w:pPr><w:bidi w:val="0"/><w:jc w:val="left"/></w:pPr>${runs}</w:p></w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles ${ns}>${styles}</w:styles>`)
  });
}
function run(value: string, complex: string, properties = ""): string {
  return `<w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"${complex ? ` w:cs="${complex}"` : ""}/><w:sz w:val="24"/><w:szCs w:val="24"/>${properties}</w:rPr><w:t xml:space="preserve">${value}</w:t></w:r>`;
}
function inspect(output: Uint8Array) {
  const parts = readZipArchiveEntries(output);
  const root = parseXml(decode(parts.get("content.xml")), {retainContent: true});
  const styles = [...elements(parseXml(decode(parts.get("styles.xml")), {retainContent: true})), ...elements(root)].filter(node => node.localName === "style");
  function family(style: XmlElement | undefined): string | undefined {
    if (!style) return undefined;
    const properties = style.children.find(node => node.localName === "text-properties");
    return (properties && attr(properties, "font-family-complex")) ?? family(styles.find(node => attr(node, "name") === attr(style, "parent-style-name")));
  }
  const result: {text: string; complex: string | undefined}[] = [];
  function visit(node: XmlElement, inherited?: string) {
    const style = styles.find(style => attr(style, "name") === attr(node, "style-name"));
    const complex = family(style) ?? inherited;
    if (node.localName === "span" && !node.children.some(child => child.localName === "span")) {
      const properties = style!.children.find(node => node.localName === "text-properties")!;
      assert.equal(attr(properties, "font-family"), "Arial");
      assert.equal(attr(properties, "font-size"), "12pt");
      result.push({text: text(node), complex});
    } else for (const child of node.children) visit(child, complex);
  }
  visit(root);
  return result;
}

// The recorded LibreOffice WASM 2.7.2 controls keep Arial for Latin text and
// independently select these four complex-script families for Hebrew and digits.
for (const family of ["Arial", "Times New Roman", "Courier New", "DejaVu Sans", ""])
for (const value of ["ABC 123.", "ABC אבג 123."]) it(`preserves independent complex font ${family || "(absent)"} in ${value}`, async () => {
  const input = document(run(value, family)), original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--headless", "--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(inspect(files.get("/source.odt")!), [{text: value, complex: family || undefined}]);
  assert.deepEqual(input, original);
});

it("keeps inherited, overridden and absent complex fonts separate in adjacent runs", async () => {
  const input = document(
    run("Inherited אבג ", "", '<w:rStyle w:val="Child"/>') +
    run("Override אבג ", "Courier New", '<w:rStyle w:val="Child"/>') +
    run("Escaped אבג ", "A&amp;B &quot;Complex&quot;") +
    run("Absent אבג", ""),
    '<w:style w:type="character" w:styleId="Base"><w:rPr><w:rFonts w:cs="Times New Roman"/></w:rPr></w:style><w:style w:type="character" w:styleId="Child"><w:basedOn w:val="Base"/></w:style>'
  );
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(inspect(files.get("/source.odt")!), [
    {text: "Inherited אבג ", complex: "Times New Roman"},
    {text: "Override אבג ", complex: "Courier New"},
    {text: "Escaped אבג ", complex: 'A&B "Complex"'},
    {text: "Absent אבג", complex: undefined}
  ]);
});

for (const route of ["file", "command"] as const) it(`preserves complex fonts through the ${route} route`, async () => {
  const fs = createMemoryFuseFileSystem(), input = document(run("ABC אבג 123.", "Times New Roman"));
  try {
    await writeFuseFile(fs, "/source.docx", input);
    await writeFuseFile(fs, "/source.odt", encode("previous ODT"));
    const args = ["--headless", "--convert-to", "odt:writer8", "/source.docx"];
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr
    });
    assert.equal(result.exitCode, 0);
    assert.deepEqual(inspect(await readFuseFile(fs, "/source.odt")), [{text: "ABC אבג 123.", complex: "Times New Roman"}]);
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await fs.destroy();}
});
