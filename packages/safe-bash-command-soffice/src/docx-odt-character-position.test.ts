import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-character-position/${name}.docx`, import.meta.url)));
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
  return content.filter(node => node.localName === "span" && !node.children.some(child => child.localName === "span")).map(span => {
    const style = content.find(node => node.localName === "style" && attr(node, "name") === attr(span, "style-name"))!;
    const properties = style.children.find(node => node.localName === "text-properties")!;
    return {text: text(span), position: attr(properties, "text-position"), properties};
  });
}

// Recorded LibreOffice WASM converter 2.7.2: +/-6 half-points at 12pt
// becomes +/-25% escapement with 100% character size; zero behaves as absent.
for (const [name, position] of [["position--6", "-25% 100%"], ["position-6", "25% 100%"], ["position-0", undefined],
  ["position-mixed--6", "-25% 100%"], ["position-mixed-6", "25% 100%"], ["position-mixed-0", undefined], ["plain", undefined]] as const)
it(`preserves supplied ${name} character position in ODT`, async () => {
  const input = fixture(name), original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(input, original);
  const runs = inspect(files.get("/source.odt")!);
  const mixed = name.includes("mixed") && position !== undefined, middle = name.endsWith("--6") ? "Lowered" : "Raised";
  assert.deepEqual(runs.map(run => run.text), mixed ? ["Before ", middle, " After"] : [name === "position-mixed-0" ? "Before Raised After" : "Mix Ab12 Word"]);
  assert.deepEqual(runs.map(run => run.position), mixed ? [undefined, position, undefined] : [position]);
  for (const {properties} of runs) {
    assert.equal(attr(properties, "font-size"), "12pt");
    assert.equal(attr(properties, "font-family"), "Arial");
    assert.equal(attr(properties, "letter-spacing"), undefined);
    assert.equal(attr(properties, "color"), undefined);
  }
});

for (const [route, name, position, middle] of [["file", "position-mixed--6", "-25% 100%", "Lowered"], ["command", "position-mixed-6", "25% 100%", "Raised"], ["file", "position-mixed-0", undefined, "Raised"], ["command", "position-mixed-0", undefined, "Raised"]] as const)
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
    const runs = inspect(await readFuseFile(fs, "/source.odt"));
    assert.deepEqual(runs.map(({text, position}) => ({text, position})), position === undefined ? [{text: "Before Raised After", position}] : [
      {text: "Before ", position: undefined}, {text: middle, position}, {text: " After", position: undefined}
    ]);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await fs.destroy();}
});

for (const table of [false, true]) it(`keeps explicit offsets, resets and nominal font sizes in ${table ? "table" : "body"} runs`, async () => {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const cases = [
    ["Before ", "", undefined, "12pt"],
    [" café  🙂 ".repeat(2000), '<w:position w:val="6"/>', "25% 100%", "12pt"],
    ["Lowered", '<w:position w:val="-6"/>', "-25% 100%", "12pt"],
    ["Reset", '<w:position w:val="0"/>', undefined, "12pt"],
    ["Larger", '<w:position w:val="6"/>', "12.5% 100%", "24pt"],
    ["Fraction", '<w:position w:val="1"/>', "2.5% 100%", "20pt"],
    ["Explicit over script", '<w:vertAlign w:val="superscript"/><w:position w:val="-6"/>', "-25% 100%", "12pt"],
    ["Zero super", '<w:vertAlign w:val="superscript"/><w:position w:val="0"/>', "super 58%", "12pt"],
    ["Zero sub", '<w:vertAlign w:val="subscript"/><w:position w:val="0"/>', "sub 58%", "12pt"],
    [" After", "", undefined, "12pt"],
    ["Super", '<w:vertAlign w:val="superscript"/>', "super 58%", "12pt"],
    ["Sub", '<w:vertAlign w:val="subscript"/>', "sub 58%", "12pt"]
  ] as const;
  const paragraph = `<w:p>${cases.map(([text, properties, , size]) => `<w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="${parseFloat(size!) * 2}"/><w:b/><w:i/><w:color w:val="123456"/><w:spacing w:val="40"/>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`).join("")}</w:p>`;
  const input = createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns}><w:body>${table ? `<w:tbl><w:tr><w:tc>${paragraph}</w:tc></w:tr></w:tbl>` : paragraph}</w:body></w:document>`)
  });
  const original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(input, original);
  const runs = inspect(files.get("/source.odt")!);
  assert.deepEqual(runs.map(run => run.position), cases.map(([, , position]) => position));
  assert.deepEqual(runs.map(run => run.text), cases.map(([text]) => text));
  assert.deepEqual(runs.map(run => attr(run.properties, "font-size")), cases.map(([, , , size]) => size));
  for (const {properties} of runs) {
    for (const [name, value] of [["font-weight", "bold"], ["font-style", "italic"], ["color", "#123456"], ["font-family", "Arial"], ["letter-spacing", "2pt"]]) assert.equal(attr(properties, name!), value);
  }
});

// The WASM reference renders inherited downward paragraph positions exactly like
// direct positions at equal font sizes, preserving the nominal size (including in table cells).
for (const table of [false, true]) for (const size of [12, 24, 36]) for (const position of [-6, -12]) for (const childZero of [false, true])
it(`inherits paragraph baseline ${position} at ${size}pt (table=${table}, childZero=${childZero})`, async () => {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const run = (text: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t>${text}</w:t></w:r>`;
  const paragraph = `<w:p><w:pPr><w:pStyle w:val="Child"/></w:pPr>${run("A", '<w:position w:val="6"/>')}${run("B")}${run("C", '<w:position w:val="6"/>')}${run("Zero", '<w:position w:val="0"/>')}${run("Direct", '<w:position w:val="-2"/>')}</w:p>`;
  const input = createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns}><w:body>${table ? `<w:tbl><w:tr><w:tc>${paragraph}</w:tc></w:tr></w:tbl>` : paragraph}</w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles ${ns}><w:style w:type="paragraph" w:styleId="Parent"><w:rPr><w:sz w:val="${size * 2}"/><w:position w:val="${position}"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Parent"/>${childZero ? '<w:rPr><w:position w:val="0"/></w:rPr>' : ""}</w:style></w:styles>`)
  });
  const original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(input, original);
  const runs = inspect(files.get("/source.odt")!);
  assert.deepEqual(runs.map(run => run.text), ["A", "B", "C", "Zero", "Direct"]);
  const percent = (halfPoints: number) => `${halfPoints * 50 / size}% 100%`;
  const inherited = `${-Math.round(-position * 50 / size)}% 100%`;
  assert.deepEqual(runs.map(run => run.position), [percent(6), inherited, percent(6), inherited, percent(-2)]);
  assert.deepEqual(runs.map(run => attr(run.properties, "font-size")), Array(5).fill(`${size}pt`));
});

const inheritedPositionInput = createStoredZipArchive({
  "word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${[
    ["Child", "Inherited"], ["Zero", "Reset"], ["Positive", "Positive"], ["Near", "Nearest"], ["", "Plain"]
  ].map(([style, text]) => `<w:p><w:pPr><w:pStyle w:val="${style}"/></w:pPr><w:r><w:rPr><w:rStyle w:val="Character"/></w:rPr><w:t>${text}</w:t></w:r></w:p>`).join("")}</w:body></w:document>`),
  "word/styles.xml": encode(`<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
    <w:style w:type="paragraph" w:styleId="Parent"><w:rPr><w:position w:val="-6"/></w:rPr></w:style>
    <w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Parent"/></w:style>
    <w:style w:type="paragraph" w:styleId="Zero"><w:basedOn w:val="Child"/><w:rPr><w:position w:val="0"/></w:rPr></w:style>
    <w:style w:type="paragraph" w:styleId="Positive"><w:basedOn w:val="Child"/><w:rPr><w:position w:val="6"/></w:rPr></w:style>
    <w:style w:type="paragraph" w:styleId="Near"><w:basedOn w:val="Child"/><w:rPr><w:position w:val="-12"/></w:rPr></w:style>
    <w:style w:type="character" w:styleId="Character"><w:rPr><w:position w:val="-20"/></w:rPr></w:style>
  </w:styles>`)
});

for (const route of ["file", "command"] as const) it(`resolves paragraph offsets over automatic character-style scripts (${route})`, async () => {
  const fs = createMemoryFuseFileSystem();
  let chunks = 0;
  const filesystem = new Proxy(fs, {get(target, key) {
    if (key === "publish") return async (parent: Parameters<NonNullable<typeof fs.publish>>[0], name: Uint8Array, source: AsyncIterable<Uint8Array>, options: Parameters<NonNullable<typeof fs.publish>>[3]) =>
      target.publish!(parent, name, (async function* () {for await (const bytes of source) {chunks++; assert.ok(bytes.length <= 16384); yield bytes;}})(), options);
    const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
  }});
  try {
    await writeFuseFile(fs, "/source.docx", inheritedPositionInput); await writeFuseFile(fs, "/source.odt", encode("previous"));
    const args = ["--headless", "--convert-to", "odt", "/source.docx"];
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem, stdout, stderr}) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs: filesystem, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr
    });
    assert.equal(result.exitCode, 0);
    assert.ok(chunks);
    const output = await readFuseFile(fs, "/source.odt"), runs = inspect(output);
    const content = parseXml(decode(readZipArchiveEntries(output).get("content.xml")), {retainContent: true});
    assert.deepEqual([...elements(content)].filter(node => node.localName === "p").map(text), ["Inherited", "Reset", "Positive", "Nearest", "Plain"]);
    // Zero leaves the inherited downward offset intact; named styles retain their own spans.
    assert.deepEqual(runs.map(run => run.text), ["Inherited", "Reset", "Positive", "Nearest", "Plain"]);
    // A character-style negative position supplies automatic subscript where
    // no paragraph offset wins, as recorded in docx-character-style-position.
    assert.deepEqual(runs.map(run => run.position), ["-27% 100%", "-27% 100%", "sub 58%", "-55% 100%", "sub 58%"]);
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), inheritedPositionInput);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await fs.destroy();}
});

for (const mode of ["input limit", "output limit", "cancel"] as const) it(`preserves inherited-position input and output sentinel on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode), saved = encode("previous");
  try {
    await writeFuseFile(fs, "/source.docx", inheritedPositionInput); await writeFuseFile(fs, "/source.odt", saved);
    const filesystem = new Proxy(fs, {get(target, key) {
      if (key === "publish" && mode === "cancel") return async (...args: Parameters<NonNullable<typeof fs.publish>>) => {controller.abort(failure); return target.publish!(...args);};
      const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
    }});
    await assert.rejects(runSofficeFileCli(["--convert-to", "odt", "/source.docx"], {filesystem, signal: controller.signal,
      limits: mode === "input limit" ? {maxInputBytes: 10} : mode === "output limit" ? {maxOutputBytes: 100} : {},
      stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(decode(bytes));}}
    }), error => mode === "cancel" ? error === failure : error instanceof RangeError);
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), inheritedPositionInput);
    assert.deepEqual(await readFuseFile(fs, "/source.odt"), saved);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await fs.destroy();}
});
