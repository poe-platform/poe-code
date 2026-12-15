import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-underline-pattern/${name}.docx`, import.meta.url)));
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
  return content.filter(node => node.localName === "span").map(span => {
    const style = content.find(node => node.localName === "style" && attr(node, "name") === attr(span, "style-name"))!;
    const properties = style.children.find(node => node.localName === "text-properties")!;
    return {text: text(span), underline: attr(properties, "text-underline-style") ?? "none", type: attr(properties, "text-underline-type"), properties};
  });
}

// Recorded @matbee/libreoffice-converter 2.7.2 WASM ODT properties for these
// unchanged DOCX inputs: dotted/dash/wave, solid single/double, word-only,
// explicit red/blue underline RGB independent of glyph color, and no underline.
for (const [name, expected] of [["red", "solid"], ["blue", "solid"], ["words", "solid"], ["dotted", "dotted"], ["dash", "dash"], ["wave", "wave"], ["single", "solid"], ["double", "solid"], ["plain", "none"]] as const)
it(`preserves the supplied ${name} underline in ODT`, async () => {
  const input = fixture(name), original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(input, original);
  const runs = inspect(files.get("/source.odt")!);
  assert.equal(runs.map(run => run.text).join(""), "Mix Ab12 Word");
  assert.ok(runs.length);
  for (const run of runs) {
    assert.equal(run.underline, expected);
    assert.equal(attr(run.properties, "text-underline-color"), name === "red" ? "#ff0000" : name === "blue" ? "#0000ff" : undefined);
    assert.equal(attr(run.properties, "color") ?? "#000000", "#000000");
    assert.equal(attr(run.properties, "text-underline-mode"), name === "words" ? "skip-white-space" : undefined);
    assert.equal(run.type, name === "plain" ? undefined : name === "double" ? "double" : "single");
    assert.equal(attr(run.properties, "font-size"), "12pt");
    assert.equal(attr(run.properties, "font-family"), "Arial");
  }
});

for (const [route, name, color] of [["file", "red", "#ff0000"], ["command", "blue", "#0000ff"], ["file", "words", undefined], ["command", "words", undefined]] as const) it(`preserves ${name} underline through the ${route} route`, async () => {
  const fs = createMemoryFuseFileSystem(), input = fixture(name), original = input.slice();
  await writeFuseFile(fs, "/source.docx", input); await writeFuseFile(fs, "/source.odt", encode("previous"));
  const args = ["--headless", "--convert-to", "odt:writer8", "--outdir", "/", "/source.docx"];
  const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}};
  const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({
    command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr
  });
  assert.equal(result.exitCode, 0);
  assert.deepEqual(await readFuseFile(fs, "/source.docx"), original);
  assert.deepEqual(inspect(await readFuseFile(fs, "/source.odt")).map(({text, underline, properties}) => ({text, underline, color: attr(properties, "color") ?? "#000000", underlineColor: attr(properties, "text-underline-color"), mode: attr(properties, "text-underline-mode")})), [{text: "Mix Ab12 Word", underline: "solid", color: "#000000", underlineColor: color, mode: name === "words" ? "skip-white-space" : undefined}]);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
});

it("keeps underline patterns and independent RGB within mixed runs and streamed table-cell text", async () => {
  const label = " café  🙂 ".repeat(2000);
  const cases = [["Before ", "none", undefined], [label, "words", "ff0000"], ["Waves", "wave", "0000ff"], ["Dots", "dotted", "000000"], ["Dashes", "dash", undefined], [" After", "none", undefined]] as const;
  const input = createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:tbl><w:tr><w:tc><w:p>${cases.map(([text, underline, color]) => `<w:r><w:rPr><w:u w:val="${underline}"${color ? ` w:color="${color}"` : ""}/><w:b/><w:i/><w:color w:val="123456"/></w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`).join("")}</w:p></w:tc></w:tr></w:tbl></w:body></w:document>`)});
  const original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(input, original);
  const runs = inspect(files.get("/source.odt")!);
  assert.deepEqual(runs.map(({text, underline, properties}) => [text, attr(properties, "text-underline-mode") === "skip-white-space" ? "words" : underline, attr(properties, "text-underline-color")?.slice(1)]), cases);
  for (const run of runs) {
    for (const [name, value] of [["font-weight", "bold"], ["font-style", "italic"], ["color", "#123456"]]) assert.equal(attr(run.properties, name!), value);
  }
});

for (const mode of ["input limit", "output limit", "cancel"] as const) it(`preserves underlined input and output sentinel on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = fixture("red"), saved = encode("previous");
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
});

// Recorded LibreOffice WASM 2.7.2: thick, dottedHeavy and dashedHeavy use solid/dotted/dash, single type and bold width;
// dashLongHeavy, dashDotHeavy and dashDotDotHeavy use long-dash/dot-dash/dot-dot-dash with single type and bold width;
// wavyHeavy uses wave/single/bold.
// ordinary single, dash, long-dash, wave, double-wave, dash-dot and dash-dot-dot retain automatic width.
for (const font of ["Arial", "Times New Roman", "Courier New"])
for (const kind of ["thick", "single", "dash", "dashLong", "wave", "wavyDouble", "dotDash", "dotDotDash", "dotted", "dottedHeavy", "dashedHeavy", "dashLongHeavy", "dashDotHeavy", "dashDotDotHeavy", "wavyHeavy"])
it(`preserves direct ${kind} underline width in ODT (${font})`, async () => {
  const input = createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:rPr><w:rFonts w:ascii="${font}" w:hAnsi="${font}"/><w:sz w:val="24"/><w:u w:val="${kind}"/></w:rPr><w:t>AV VA AV</w:t></w:r></w:p></w:body></w:document>`)});
  const original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--headless", "--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(input, original);
  const runs = inspect(files.get("/source.odt")!);
  assert.equal(runs.map(run => run.text).join(""), "AV VA AV");
  for (const run of runs) {
    assert.equal(run.underline, kind === "dashedHeavy" ? "dash" : kind === "dottedHeavy" || kind === "dotted" ? "dotted" : kind === "dotDotDash" || kind === "dashDotDotHeavy" ? "dot-dot-dash" : kind === "dotDash" || kind === "dashDotHeavy" ? "dot-dash" : kind === "wavyDouble" || kind === "wavyHeavy" ? "wave" : kind === "dashLong" || kind === "dashLongHeavy" ? "long-dash" : kind === "dash" || kind === "wave" ? kind : "solid");
    assert.equal(run.type, kind === "wavyDouble" ? "double" : "single");
    assert.equal(attr(run.properties, "text-underline-width") ?? "auto", kind === "thick" || kind === "dottedHeavy" || kind === "dashedHeavy" || kind === "dashLongHeavy" || kind === "dashDotHeavy" || kind === "dashDotDotHeavy" || kind === "wavyHeavy" ? "bold" : "auto");
    assert.equal(attr(run.properties, "font-family"), font);
    assert.equal(attr(run.properties, "font-size"), "12pt");
    assert.equal(attr(run.properties, "color") ?? "#000000", "#000000");
  }
});
