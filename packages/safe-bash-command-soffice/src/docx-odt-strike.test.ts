import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-strike/${name}.docx`, import.meta.url)));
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
    const own = style.children.find(node => node.localName === "text-properties")!;
    const attributes = new Map<string, XmlElement["attributes"][number]>();
    const spans = [span];
    for (let parent = content.find(node => node.localName === "span" && node.children.includes(span)); parent;
      parent = content.find(node => node.localName === "span" && node.children.includes(parent!))) spans.unshift(parent);
    for (const bound of spans) {
      const chain: XmlElement[] = [];
      for (let selected = [...content, ...styles].find(node => node.localName === "style" && attr(node, "name") === attr(bound, "style-name")); selected;
        selected = styles.find(node => node.localName === "style" && attr(node, "name") === attr(selected!, "parent-style-name"))) chain.unshift(selected);
      for (const selected of chain) for (const property of selected.children.find(node => node.localName === "text-properties")?.attributes ?? []) attributes.set(property.name, property);
    }
    const properties = {...own, attributes: [...attributes.values()]};
    return {text: text(span), strike: attr(properties, "text-line-through-style") === "solid" ? attr(properties, "text-line-through-type") ?? "single" : "none", properties};
  });
}

// Recorded @matbee/libreoffice-converter 2.7.2 WASM ODT: double/single/none,
// with identical text, font and size. Keep the supplied DOCX controls unchanged.
for (const [name, expected] of [["double-strike", "double"], ["single-strike", "single"], ["plain", "none"]] as const)
it(`preserves the supplied ${name} decoration in ODT`, async () => {
  const input = fixture(name), original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(input, original);
  const runs = inspect(files.get("/source.odt")!);
  assert.equal(runs.map(run => run.text).join(""), "Mix Ab12");
  assert.ok(runs.length);
  for (const run of runs) {
    assert.equal(run.strike, expected);
    assert.equal(attr(run.properties, "font-size"), "12pt");
    assert.equal(attr(run.properties, "font-family"), "Arial");
  }
});

for (const route of ["file", "command"] as const) it(`preserves double strike through the ${route} route`, async () => {
  const fs = createMemoryFuseFileSystem(), input = fixture("double-strike"), original = input.slice();
  await writeFuseFile(fs, "/source.docx", input); await writeFuseFile(fs, "/source.odt", encode("previous"));
  const args = ["--headless", "--convert-to", "odt:writer8", "/source.docx"];
  const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}};
  const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({
    command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr
  });
  assert.equal(result.exitCode, 0);
  assert.deepEqual(await readFuseFile(fs, "/source.docx"), original);
  assert.deepEqual(inspect(await readFuseFile(fs, "/source.odt")).map(({text, strike}) => ({text, strike})), [{text: "Mix Ab12", strike: "double"}]);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
});

it("keeps double strike within mixed runs and streamed table-cell text", async () => {
  const label = "café ".repeat(4000), run = (text: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
  const cases = [["Before ", "", "none"], [label, '<w:dstrike w:val="1"/><w:b/><w:i/><w:u w:val="double"/><w:color w:val="123456"/>', "double"],
    ["Single", "<w:strike/>", "single"], ["Reset", '<w:dstrike w:val="0"/>', "none"], [" After", "", "none"]] as const;
  const input = createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:tbl><w:tr><w:tc><w:p>${cases.map(([text, properties]) => run(text, properties)).join("")}</w:p></w:tc></w:tr></w:tbl></w:body></w:document>`)});
  const original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(input, original);
  const runs = inspect(files.get("/source.odt")!);
  const content = parseXml(decode(readZipArchiveEntries(files.get("/source.odt")!).get("content.xml")), {retainContent: true});
  assert.equal(text([...elements(content)].find(node => node.localName === "p")!), cases.map(([text]) => text).join(""));
  assert.deepEqual(runs.flatMap(({text, strike}) => [...text].map(character => [character, strike])), cases.flatMap(([text, , strike]) => [...text].map(character => [character, strike])));
  const properties = runs.find(run => run.strike === "double")!.properties;
  for (const [name, value] of [["font-weight", "bold"], ["font-style", "italic"], ["text-underline-type", "double"], ["color", "#123456"]]) assert.equal(attr(properties, name!), value);
});

for (const mode of ["input limit", "output limit", "cancel"] as const) it(`preserves struck input and output sentinel on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = fixture("double-strike"), saved = encode("previous");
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

for (const placement of ["direct", "character"] as const)
for (const enabled of [0, 1])
it(`replaces inherited double strike in editable ODT (${placement}, strike=${enabled})`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-body-strike-reset/dstrike-strike${enabled}-${placement}.docx`, import.meta.url)));
  const original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(input, original);
  const runs = inspect(files.get("/source.odt")!);
  assert.equal(runs.map(run => run.text).join(""), "Mix Ab12");
  for (const run of runs) {
    assert.equal(run.strike, enabled ? "single" : "none");
    assert.equal(attr(run.properties, "text-line-through-style"), enabled ? "solid" : "none");
    assert.equal(attr(run.properties, "text-line-through-type"), enabled ? "single" : "none");
    assert.equal(attr(run.properties, "font-size"), "12pt");
    assert.equal(attr(run.properties, "font-family"), "Arial");
  }
});
