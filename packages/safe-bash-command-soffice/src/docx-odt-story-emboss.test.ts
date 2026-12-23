import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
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
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-story-emboss/${name}.docx`, import.meta.url)));
const recorded = JSON.parse(readFileSync(new URL("./fixtures/docx-odt-story-emboss/wasm.json", import.meta.url), "utf8")) as {
  cases: {name: string; region: string; sha256: string; expected: {text: string; emboss: boolean; font: string; size: string; color: string}}[];
};
function inspect(output: Uint8Array, region: string) {
  const entries = readZipArchiveEntries(output);
  const nodes = ["styles.xml", "content.xml"].flatMap(name => [...elements(parseXml(decode(entries.get(name)), {retainContent: true}))]);
  const root = nodes.find(node => node.localName === region)!;
  assert.ok(root, region);
  return [...elements(root)].filter(node => node.localName === "span" && !node.children.some(child => child.localName === "span")).map(span => {
    const style = nodes.find(node => node.localName === "style" && attr(node, "name") === attr(span, "style-name"))!;
    const properties = style.children.find(node => node.localName === "text-properties")!;
    return {text: text(span), emboss: attr(properties, "font-relief") === "embossed", font: attr(properties, "font-family"), size: attr(properties, "font-size"), color: attr(properties, "color")};
  });
}
async function convert(source: Uint8Array) {
  const original = source.slice(), files = new Map([["/source.docx", source]]);
  const result = await runSofficeCli(["--headless", "--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual(source, original);
  return files.get("/source.odt")!;
}

for (const row of recorded.cases) it(`preserves recorded WASM ODT story emboss: ${row.name}`, async () => {
  const source = fixture(row.name);
  assert.equal(createHash("sha256").update(source).digest("hex"), row.sha256);
  const output = await convert(source);
  assert.deepEqual(inspect(output, row.region), [row.expected]);
  assert.deepEqual(inspect(output, "body"), [{...row.expected, text: "Body", emboss: false}]);
});

for (const region of ["header", "footer"]) it(`scopes embossed ${region} spans across inherited formatting, resets and plain neighbors`, async () => {
  const entries = readZipArchiveEntries(fixture(`${region}-inherited`));
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const run = (value: string, properties = "") => `<w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="36"/>${properties}</w:rPr><w:t>${value}</w:t></w:r>`;
  const cases = [
    ["Before", "", false],
    ["Inherited", '<w:rStyle w:val="Child"/>', true],
    ["Reset", '<w:rStyle w:val="Child"/><w:emboss w:val="0"/>', false],
    ["False", '<w:rStyle w:val="Child"/><w:emboss w:val="false"/>', false],
    ["Off", '<w:rStyle w:val="Child"/><w:emboss w:val="off"/>', false],
    ["StyleReset", '<w:rStyle w:val="OffChild"/>', false],
    ["Enabled", '<w:emboss/>', true],
    ["After", "", false]
  ] as const;
  entries.set("word/styles.xml", encode(`<w:styles ${ns}><w:style w:type="character" w:styleId="Base"><w:rPr><w:emboss/></w:rPr></w:style><w:style w:type="character" w:styleId="Child"><w:basedOn w:val="Base"/></w:style><w:style w:type="character" w:styleId="Off"><w:basedOn w:val="Base"/><w:rPr><w:emboss w:val="off"/></w:rPr></w:style><w:style w:type="character" w:styleId="OffChild"><w:basedOn w:val="Off"/></w:style></w:styles>`));
  const story = [...entries.keys()].find(name => name.startsWith(`word/${region}`) && name.endsWith(".xml"))!;
  const tag = region === "header" ? "hdr" : "ftr";
  entries.set(story, encode(`<w:${tag} ${ns}><w:p>${cases.map(([value, properties]) => run(value, properties)).join("")}</w:p></w:${tag}>`));
  const output = await convert(createStoredZipArchive(Object.fromEntries(entries)));
  // Equal adjacent formatting may coalesce; inspect each original text range.
  const spans = inspect(output, region);
  assert.equal(spans.map(span => span.text).join(""), cases.map(([value]) => value).join(""));
  for (const [value, , emboss] of cases) {
    const span = spans.find(span => span.text.includes(value))!;
    assert.ok(span, value);
    assert.equal(span.emboss, emboss, value);
    assert.equal(span.font, "Arial");
    assert.equal(span.size, "18pt");
  }
});

for (const mode of ["command", "file"] as const) it(`preserves story emboss through the ${mode} API`, async () => {
  const fs = createMemoryFuseFileSystem(), source = fixture(mode === "command" ? "header-on" : "footer-inherited"), original = source.slice();
  let diagnostic = "";
  try {
    await writeFuseFile(fs, "/source.docx", source);
    const args = ["--headless", "--convert-to", "odt", "--outdir", "/", "/source.docx"];
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}};
    const result = mode === "command"
      ? await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io})
      : await runSofficeFileCli(args, {filesystem: fs, ...io});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.equal(diagnostic, "");
    const output = await readFuseFile(fs, "/source.odt");
    assert.deepEqual(output, await convert(source));
    assert.equal(inspect(output, mode === "command" ? "header" : "footer")[0]!.emboss, true);
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), original);
    assert.deepEqual(source, original);
  } finally {await fs.destroy();}
});
