import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-run-shading/odt-solid-run-shading-${name}.docx`, import.meta.url)));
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
    // Named character styles can carry paint on an enclosing span.
    let background: string | undefined;
    for (const scope of content.filter(node => node.localName === "span" && [...elements(node)].includes(span))) {
      const scopeStyle = [...content, ...styles].find(node => node.localName === "style" && attr(node, "name") === attr(scope, "style-name"))!;
      const paint = scopeStyle.children.find(node => node.localName === "text-properties");
      if (paint) background = attr(paint, "background-color") ?? background;
    }
    return {text: text(span), background: background?.toUpperCase(), properties};
  });
}

// Recorded LibreOffice WASM 2.7.2 exports the clear-fill RGB unchanged.
for (const color of ["plain", "FFFF00", "00FFFF", "0000FF", "FF0000", "FFFFFF", "123456"])
it(`preserves solid run background ${color} and surrounding unshaded text`, async () => {
  const input = fixture(color), original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--headless", "--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(input, original);
  const runs = inspect(files.get("/source.odt")!);
  assert.deepEqual(runs.map(({text, background}) => ({text, background})), color === "plain" ? [{text: "Before Shade After", background: undefined}] : [
    {text: "Before ", background: undefined},
    {text: "Shade", background: `#${color}`},
    {text: " After", background: undefined}
  ]);
  for (const {properties} of runs) {
    assert.equal(attr(properties, "font-family"), "Arial");
    assert.equal(attr(properties, "color"), "#000000");
  }
});

// LibreOffice WASM 2.7.2 keeps explicit no-paint shading distinct from omission.
for (const table of [false, true])
for (const [properties, background] of [
  ["", undefined],
  ['<w:shd w:val="nil" w:fill="auto"/>', "TRANSPARENT"],
  ['<w:shd w:val="clear" w:fill="auto"/>', "TRANSPARENT"],
  ['<w:shd w:val="nil"/>', "TRANSPARENT"],
  ['<w:shd w:val="clear" w:fill="FFFFFF"/>', "#FFFFFF"]
] as const)
it(`retains explicit transparent run boundaries (table=${table}, ${properties || "absent"})`, async () => {
  const paragraph = `<w:p>${[["Before ", ""], ["Shade", properties], [" After", ""]].map(([text, shading]) =>
    `<w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/>${shading}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`).join("")}</w:p>`;
  const input = createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${table ? `<w:tbl><w:tr><w:tc>${paragraph}</w:tc></w:tr></w:tbl>` : paragraph}</w:body></w:document>`)});
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--headless", "--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(inspect(files.get("/source.odt")!).map(({text, background}) => ({text, background})), background === undefined
    ? [{text: "Before Shade After", background: undefined}]
    : [{text: "Before ", background: undefined}, {text: "Shade", background}, {text: " After", background: undefined}]);
});

it("distinguishes inherited bare nil from direct resets and restores surrounding scopes", async () => {
  const run = (text: string, properties = "") => `<w:r><w:rPr><w:rFonts w:ascii="Arial"/>${properties}</w:rPr><w:t>${text}</w:t></w:r>`;
  const input = createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>${run("Before")}</w:p><w:p><w:pPr><w:pStyle w:val="Paint"/></w:pPr>${run("Inherited", '<w:rStyle w:val="Bare"/>')}${run("Reset", '<w:rStyle w:val="Bare"/><w:shd w:val="nil"/>')}${run("Restored")}${run("Transparent", '<w:rStyle w:val="Transparent"/>')}${run("Yellow", '<w:shd w:val="nil"/><w:highlight w:val="yellow"/>')}</w:p><w:p>${run("After")}</w:p></w:body></w:document>`),
    "word/styles.xml": encode('<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="paragraph" w:styleId="Paint"><w:rPr><w:shd w:val="clear" w:fill="123456"/></w:rPr></w:style><w:style w:type="character" w:styleId="Bare"><w:rPr><w:shd w:val="nil"/></w:rPr></w:style><w:style w:type="character" w:styleId="Transparent"><w:rPr><w:shd w:val="nil" w:fill="auto"/></w:rPr></w:style></w:styles>')
  });
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(inspect(files.get("/source.odt")!).map(({text, background}) => [text, background]), [
    ["Before", undefined], ["Inherited", "#123456"], ["Reset", "TRANSPARENT"], ["Restored", "#123456"],
    ["Transparent", "TRANSPARENT"], ["Yellow", "#FFFF00"], ["After", undefined]
  ]);
});

it("preserves shaded table-cell spans across streaming chunks and yellow highlights", async () => {
  const cases = [
    ["Before ", "", undefined],
    [" café 🙂 ".repeat(600), '<w:shd w:val="clear" w:fill="123456"/>', "#123456"],
    [" café 🙂 ".repeat(600), '<w:shd w:val="nil"/>', "TRANSPARENT"],
    ["Yellow", '<w:highlight w:val="yellow"/>', "#FFFF00"],
    [" After", "", undefined]
  ] as const;
  const input = createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:tbl><w:tr><w:tc><w:p>${cases.map(([text, properties]) => `<w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:color w:val="000000"/>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`).join("")}</w:p></w:tc></w:tr></w:tbl></w:body></w:document>`)});
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(inspect(files.get("/source.odt")!).flatMap(run => Array.from(run.text, character => [character, run.background])),
    cases.flatMap(([text, , background]) => Array.from(text, character => [character, background])));
});

for (const mode of ["file", "command", "input limit", "output limit", "cancel", "storage", "cancel storage"] as const) it(`keeps run-background ODT IO bounded and publication atomic (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const parts = readZipArchiveEntries(fixture("123456"));
  parts.set("word/document.xml", encode(decode(parts.get("word/document.xml")).replace('w:fill="123456"', 'w:fill="auto"')));
  const input = createStoredZipArchive(Object.fromEntries(parts)), saved = new TextEncoder().encode("previous ODT"), scratch = new Set<unknown>();
  let opened = 0, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes("fo:background-color=")) {
      if (mode === "storage") throw failure;
      if (mode === "cancel storage") controller.abort(failure);
    }
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); opened++; return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (mode === "cancel") controller.abort(failure); return backing.publish!(...args);}
  };
  try {
    await writeFuseFile(backing, "/source.docx", input); await writeFuseFile(backing, "/source.odt", saved);
    const args = ["--headless", "--convert-to", "odt:writer8", "/source.docx"];
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}};
    const pending = mode === "command" ? createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""), ...io}) : runSofficeFileCli(args, {
      filesystem: fs, limits: mode === "input limit" ? {maxInputBytes: 10} : mode === "output limit" ? {maxOutputBytes: 100} : {}, signal: controller.signal, ...io
    });
    if (mode === "file" || mode === "command") {
      assert.equal((await pending).exitCode, 0, diagnostic);
      assert.equal(inspect(await readFuseFile(backing, "/source.odt")).find(run => run.text === "Shade")?.background, "TRANSPARENT");
    } else {
      if (mode === "storage") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes("conversion failed: storage"), diagnostic);}
      else await assert.rejects(async () => await pending, error => mode === "cancel" || mode === "cancel storage" ? error === failure : error instanceof RangeError);
      assert.deepEqual(await readFuseFile(backing, "/source.odt"), saved);
    }
    if (mode !== "input limit") assert.ok(opened > 0);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await backing.destroy();}
});
