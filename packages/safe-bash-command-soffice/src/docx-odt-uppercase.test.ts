import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-uppercase/${name}.docx`, import.meta.url)));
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
  const definitions = [...content, ...styles].filter(node => node.localName === "style");
  const transform = (style: XmlElement | undefined): string | undefined => {
    if (!style) return undefined;
    const properties = style.children.find(node => node.localName === "text-properties");
    return (properties && attr(properties, "text-transform")) ?? transform(definitions.find(node => attr(node, "name") === attr(style, "parent-style-name")));
  };
  const runs: {text: string; uppercase: string | undefined; properties: XmlElement}[] = [];
  function visit(node: XmlElement, inherited?: string) {
    const style = definitions.find(style => attr(style, "name") === attr(node, "style-name"));
    const uppercase = transform(style) ?? inherited;
    if (node.localName === "span" && !node.children.some(child => child.localName === "span")) {
      runs.push({text: text(node), uppercase, properties: style!.children.find(child => child.localName === "text-properties")!});
    }
    for (const child of node.children) visit(child, uppercase);
  }
  visit(content.find(node => node.localName === "body")!);
  return runs;
}

// Recorded LibreOffice WASM converter 2.7.2 retains authored text and stores uppercase as formatting.
for (const [name, uppercase] of [["caps-1", "uppercase"], ["caps-0", undefined], ["smallCaps-1", undefined], ["plain", undefined]] as const)
it(`preserves supplied ${name} character uppercase in ODT`, async () => {
  const input = fixture(name), original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(input, original);
  const runs = inspect(files.get("/source.odt")!);
  assert.equal(runs.map(run => run.text).join(""), "Mix Ab12 Word");
  assert.ok(runs.length);
  for (const run of runs) {
    assert.equal(run.uppercase, uppercase);
    assert.equal(attr(run.properties, "font-variant"), name === "smallCaps-1" ? "small-caps" : undefined);
    assert.equal(attr(run.properties, "font-size"), "12pt");
    assert.equal(attr(run.properties, "font-family"), "Arial");
    assert.equal(attr(run.properties, "letter-spacing"), undefined);
  }
});

for (const [route, name, uppercase] of [["file", "caps-1", "uppercase"], ["command", "caps-1", "uppercase"]] as const)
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
    assert.deepEqual(inspect(await readFuseFile(fs, "/source.odt")).map(({text, uppercase}) => ({text, uppercase})), [{text: "Mix Ab12 Word", uppercase}]);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await fs.destroy();}
});

for (const table of [false, true]) it(`keeps inherited uppercase, explicit resets and source text in ${table ? "table" : "body"} runs`, async () => {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const cases = [
    ["Before ", "", undefined],
    [" Mix  Ab12 &amp; Word ".repeat(2000), '<w:rStyle w:val="Child"/>', "uppercase"],
    ["Reset", '<w:rStyle w:val="Child"/><w:caps w:val="0"/>', "none"],
    ["Enabled", '<w:caps/>', "uppercase"],
    ["False", '<w:caps w:val="false"/>', undefined],
    ["Small", '<w:smallCaps/>', undefined],
    [" After", "", undefined]
  ] as const;
  const paragraph = `<w:p>${cases.map(([text, properties]) => `<w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/><w:b/><w:i/><w:color w:val="123456"/><w:spacing w:val="40"/><w:w w:val="150"/>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`).join("")}</w:p>`;
  const input = createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns}><w:body>${table ? `<w:tbl><w:tr><w:tc>${paragraph}</w:tc></w:tr></w:tbl>` : paragraph}</w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles ${ns}><w:style w:type="character" w:styleId="Caps"><w:rPr><w:caps/></w:rPr></w:style><w:style w:type="character" w:styleId="Child"><w:basedOn w:val="Caps"/></w:style></w:styles>`)
  });
  const original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(input, original);
  const runs = inspect(files.get("/source.odt")!);
  assert.deepEqual(runs.map(run => run.uppercase), cases.map(([, , uppercase]) => uppercase));
  assert.deepEqual(runs.map(run => run.text), cases.map(([text]) => text.replaceAll("&amp;", "&")));
  assert.deepEqual(runs.filter(run => attr(run.properties, "font-variant") === "small-caps").map(run => run.text), ["Small"]);
  for (const {properties} of runs) {
    for (const [name, value] of [["font-weight", "bold"], ["font-style", "italic"], ["color", "#123456"], ["font-family", "Arial"], ["font-size", "12pt"], ["letter-spacing", "2pt"], ["text-scale", "150%"]]) assert.equal(attr(properties, name!), value);
  }
});

it("retains uppercase when it is the run's only formatting", async () => {
  const input = createStoredZipArchive({"word/document.xml": encode('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Before </w:t></w:r><w:r><w:rPr><w:caps/></w:rPr><w:t>Mix Ab12 Word</w:t></w:r><w:r><w:t> After</w:t></w:r></w:p></w:body></w:document>')});
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(inspect(files.get("/source.odt")!).filter(run => run.uppercase !== undefined).map(({text, uppercase}) => ({text, uppercase})), [{text: "Mix Ab12 Word", uppercase: "uppercase"}]);
});
