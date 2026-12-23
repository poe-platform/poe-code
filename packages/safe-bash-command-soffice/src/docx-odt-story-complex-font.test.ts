import assert from "node:assert/strict";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";
import {escapeHtmlText} from "./html.js";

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
    "word/document.xml": encode(`<w:document ${ns} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p>${run("Body אבג", "Courier New")}</w:p><w:sectPr><w:headerReference w:type="default" r:id="header"/><w:footerReference w:type="default" r:id="footer"/></w:sectPr></w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles ${ns}>${styles}</w:styles>`),
    "word/_rels/document.xml.rels": encode(`<Relationships>${["header", "footer"].map(kind => `<Relationship Id="${kind}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}" Target="${kind}.xml"/>`).join("")}</Relationships>`),
    "word/header.xml": encode(`<w:hdr ${ns}><w:p>${runs}</w:p></w:hdr>`),
    "word/footer.xml": encode(`<w:ftr ${ns}><w:p>${runs}</w:p></w:ftr>`)
  });
}
function run(value: string, complex: string, properties = ""): string {
  return `<w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"${complex ? ` w:cs="${complex}"` : ""}/><w:sz w:val="24"/><w:szCs w:val="24"/>${properties}</w:rPr><w:t xml:space="preserve">${value}</w:t></w:r>`;
}
function inspect(output: Uint8Array) {
  const parts = readZipArchiveEntries(output);
  const styles = [...elements(parseXml(decode(parts.get("styles.xml")), {retainContent: true}))];
  const content = [...elements(parseXml(decode(parts.get("content.xml")), {retainContent: true}))];
  const runs = (nodes: XmlElement[]) => nodes.filter(node => node.localName === "span" && !node.children.some(child => child.localName === "span")).map(span => {
    const style = [...styles, ...content].find(node => node.localName === "style" && attr(node, "name") === attr(span, "style-name"))!;
    const properties = style.children.find(node => node.localName === "text-properties")!;
    assert.equal(attr(properties, "font-family"), "Arial");
    assert.equal(attr(properties, "font-size"), "12pt");
    assert.equal(attr(properties, "font-weight"), "normal");
    assert.equal(attr(properties, "font-style"), "normal");
    return {text: text(span), complex: attr(properties, "font-family-complex")};
  });
  assert.deepEqual(runs(content), [{text: "Body אבג", complex: "Courier New"}]);
  return ["header", "footer"].map(kind => runs([...elements(styles.find(node => node.localName === kind)!)]));
}

// The recorded LibreOffice WASM 2.7.2 controls keep Arial for Latin text and
// independently select the four supported complex-script families below.
// Custom names must also survive editable conversion without an installed font.
for (const family of ["Arial", "Times New Roman", "Courier New", "DejaVu Sans", "", "Custom Font", 'A&B "Complex"'])
for (const value of ["ABC 123.", "ABC אבג 123."]) it(`preserves independent story complex font ${family || "(absent)"} in ${value}`, async () => {
  const input = document(run(value, escapeHtmlText(family))), original = input.slice(), files = new Map([["/source.docx", input], ["/source.odt", encode("previous ODT")]]);
  const result = await runSofficeCli(["--headless", "--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  for (const story of inspect(files.get("/source.odt")!)) assert.deepEqual(story, [{text: value, complex: family || undefined}]);
  assert.deepEqual(input, original);
});

it("keeps inherited, overridden and absent complex fonts separate in adjacent story runs", async () => {
  const input = document(
    run("Inherited אבג ", "", '<w:rStyle w:val="Child"/>') +
    run("Override אבג ", "Courier New", '<w:rStyle w:val="Child"/>') +
    run("Escaped אבג ", "A&amp;B &quot;Complex&quot;") +
    run("Absent אבג", ""),
    '<w:style w:type="character" w:styleId="Base"><w:rPr><w:rFonts w:cs="Custom Font"/></w:rPr></w:style><w:style w:type="character" w:styleId="Child"><w:basedOn w:val="Base"/></w:style>'
  );
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  for (const story of inspect(files.get("/source.odt")!)) assert.deepEqual(story, [
    {text: "Inherited אבג ", complex: "Custom Font"},
    {text: "Override אבג ", complex: "Courier New"},
    {text: "Escaped אבג ", complex: 'A&B "Complex"'},
    {text: "Absent אבג", complex: undefined}
  ]);
});

it("still rejects unavailable complex fonts when rendering PDF", async () => {
  const input = document(run("ABC אבג 123.", "Custom Font")), saved = encode("previous PDF");
  const files = new Map([["/source.docx", input], ["/source.pdf", saved]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/source.docx"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("Unsupported DOCX run font family"), result.stderr);
  assert.deepEqual(files.get("/source.docx"), input);
  assert.deepEqual(files.get("/source.pdf"), saved);
});

for (const route of ["file", "command"] as const) it(`preserves story complex fonts through the ${route} route`, async () => {
  const fs = createMemoryFuseFileSystem(), input = document(run("ABC אבג 123.", "Custom Font"));
  try {
    await writeFuseFile(fs, "/source.docx", input);
    await writeFuseFile(fs, "/source.odt", encode("previous ODT"));
    const args = ["--headless", "--convert-to", "odt:writer8", "/source.docx"];
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr
    });
    assert.equal(result.exitCode, 0);
    for (const story of inspect(await readFuseFile(fs, "/source.odt"))) assert.deepEqual(story, [{text: "ABC אבג 123.", complex: "Custom Font"}]);
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await fs.destroy();}
});

for (const mode of ["input limit", "output limit", "cancel"] as const) it(`keeps complex-font story source and output sentinel on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = document(run("ABC אבג 123.", "Custom Font")), saved = encode("previous");
  try {
    await writeFuseFile(fs, "/source.docx", input); await writeFuseFile(fs, "/source.odt", saved);
    const filesystem = new Proxy(fs, {get(target, key) {
      if (key === "publish" && mode === "cancel") return async (...args: Parameters<NonNullable<typeof fs.publish>>) => {controller.abort(failure); return target.publish!(...args);};
      const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
    }});
    await assert.rejects(runSofficeFileCli(["--convert-to", "odt", "/source.docx"], {filesystem, signal: controller.signal,
      limits: mode === "input limit" ? {maxInputBytes: 10} : mode === "output limit" ? {maxOutputBytes: 100} : {},
      stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(decode(bytes));}}
    }), error => mode === "cancel" ? error === failure : error instanceof RangeError);
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/source.odt"), saved);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await fs.destroy();}
});
