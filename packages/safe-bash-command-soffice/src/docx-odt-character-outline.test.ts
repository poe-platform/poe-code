import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-character-outline/${name}.docx`, import.meta.url)));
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
  const allStyles = [...content, ...styles].filter(node => node.localName === "style");
  function outline(name: string | undefined): string | undefined {
    const style = allStyles.find(node => attr(node, "name") === name);
    if (!style) return undefined;
    const properties = style.children.find(node => node.localName === "text-properties");
    return (properties && attr(properties, "text-outline")) ?? outline(attr(style, "parent-style-name"));
  }
  const runs: {text: string; outline: string | undefined; properties: XmlElement}[] = [];
  function visit(node: XmlElement, inherited?: string) {
    const effective = outline(attr(node, "style-name")) ?? inherited;
    if (node.localName === "span" && !node.children.some(child => child.localName === "span")) {
      const style = allStyles.find(style => attr(style, "name") === attr(node, "style-name"))!;
      runs.push({text: text(node), outline: effective, properties: style.children.find(child => child.localName === "text-properties")!});
    } else for (const child of node.children) visit(child, effective);
  }
  visit(content.find(node => node.localName === "body")!);
  return runs;
}

// Recorded LibreOffice WASM converter 2.7.2 ODT enables style:text-outline only for outline-1.
for (const [name, outline] of [["outline-1", "true"], ["outline-0", undefined], ["plain", undefined]] as const)
it(`preserves supplied ${name} character outline in ODT`, async () => {
  const input = fixture(name), original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(input, original);
  const runs = inspect(files.get("/source.odt")!);
  assert.equal(runs.map(run => run.text).join(""), "Mix Ab12 Word");
  assert.ok(runs.length);
  for (const run of runs) {
    assert.equal(run.outline, outline);
    assert.equal(attr(run.properties, "font-size"), "12pt");
    assert.equal(attr(run.properties, "font-family"), "Arial");
    assert.equal(attr(run.properties, "letter-spacing"), undefined);
  }
});

for (const [route, name, outline] of [["file", "outline-1", "true"], ["command", "outline-1", "true"]] as const)
it(`preserves ${name} through the ${route} route`, async () => {
  const fs = createMemoryFuseFileSystem(), input = fixture(name), original = input.slice();
  let chunks = 0;
  const filesystem = new Proxy(fs, {get(target, key) {
    if (key === "publish") return async (parent: Parameters<NonNullable<typeof fs.publish>>[0], name: Uint8Array, source: AsyncIterable<Uint8Array>, options: Parameters<NonNullable<typeof fs.publish>>[3]) =>
      target.publish!(parent, name, (async function* () {for await (const bytes of source) {chunks++; assert.ok(bytes.length <= 16384); yield bytes;}})(), options);
    const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
  }});
  try {
    await writeFuseFile(fs, "/source.docx", input); await writeFuseFile(fs, "/source.odt", encode("previous"));
    const args = ["--headless", "--convert-to", "odt:writer8", "--outdir", "/", "/source.docx"];
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem, stdout, stderr}) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs: filesystem, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr
    });
    assert.equal(result.exitCode, 0);
    assert.ok(chunks);
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), original);
    assert.deepEqual(inspect(await readFuseFile(fs, "/source.odt")).map(({text, outline}) => ({text, outline})), [{text: "Mix Ab12 Word", outline}]);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await fs.destroy();}
});

it("keeps inherited outline and explicit resets in streamed table-cell runs", async () => {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const cases = [
    ["Before ", "", undefined],
    [" café  🙂 ".repeat(2000), '<w:rStyle w:val="Child"/>', "true"],
    ["Reset", '<w:rStyle w:val="Child"/><w:outline w:val="0"/>', "false"],
    ["Enabled", '<w:outline/>', "true"],
    ["False", '<w:outline w:val="false"/>', undefined],
    [" After", "", undefined]
  ] as const;
  const input = createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns}><w:body><w:tbl><w:tr><w:tc><w:p>${cases.map(([text, properties]) => `<w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/><w:b/><w:i/><w:color w:val="123456"/><w:spacing w:val="40"/><w:w w:val="150"/>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`).join("")}</w:p></w:tc></w:tr></w:tbl></w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles ${ns}><w:style w:type="character" w:styleId="Outlined"><w:rPr><w:outline/></w:rPr></w:style><w:style w:type="character" w:styleId="Child"><w:basedOn w:val="Outlined"/></w:style></w:styles>`)
  });
  const original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(input, original);
  const runs = inspect(files.get("/source.odt")!);
  assert.deepEqual(runs.flatMap(run => Array.from(run.text, character => [character, run.outline])),
    cases.flatMap(([text, , outline]) => Array.from(text, character => [character, outline])));
  for (const {properties} of runs) {
    for (const [name, value] of [["font-weight", "bold"], ["font-style", "italic"], ["color", "#123456"], ["font-family", "Arial"], ["font-size", "12pt"], ["letter-spacing", "2pt"], ["text-scale", "150%"]]) assert.equal(attr(properties, name!), value);
  }
});
