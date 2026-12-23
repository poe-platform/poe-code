import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/docx-odt-story-internal-links/reference.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-story-internal-links/${name}`, import.meta.url)));
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.localName === "s") return " ".repeat(Number(attr(node, "c") ?? 1));
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
function inspect(output: Uint8Array) {
  const parts = readZipArchiveEntries(output);
  return ["content.xml", "styles.xml"].flatMap(part => [...elements(parseXml(decode(parts.get(part)), {retainContent: true}))]);
}

// These exact canonical element inputs and ODT link/bookmark records come from
// LibreOffice WASM 2.7.2. Its ODT rereads resolve #Topic to page two from both pages.
for (const sample of reference.cases) it(`retains recorded ODT bookmark link scope: ${sample.name}`, async t => {
  const input = fixture(sample.fixture), original = input.slice(), fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  await writeFuseFile(fs, "/input.docx", input);
  const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
    ...createCommandArguments(["--headless", "--convert-to", "odt", "--outdir", "/output", "/input.docx"]),
    signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
    stderr: {async write(bytes) {assert.fail(decode(bytes));}}});
  assert.equal(result.exitCode, 0);
  const nodes = inspect(await readFuseFile(fs, "/output/input.odt"));
  const scope = nodes.find(node => node.localName === (sample.story === "body" ? "text" : sample.story))!;
  assert.deepEqual([...elements(scope)].filter(node => node.localName === "a").map(node => ({text: text(node), href: attr(node, "href")})), sample.links);
  assert.equal(nodes.filter(node => node.localName === "a").length, sample.links.length);
  assert.ok([...elements(scope)].some(node => node.localName === "p" && text(node) === "Before Open guide after."));
  assert.deepEqual(nodes.filter(node => node.localName.startsWith("bookmark-")).map(node => ({kind: node.localName, name: attr(node, "name")})), sample.bookmarks);
  const destination = nodes.find(node => node.localName === "p" && text(node) === "Before target Destination after target.")!;
  const start = destination.children.findIndex(node => node.localName === "bookmark-start");
  const end = destination.children.findIndex(node => node.localName === "bookmark-end");
  assert.ok(start >= 0 && end > start);
  assert.equal(destination.children.slice(start + 1, end).map(text).join(""), "Destination");
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
  assert.deepEqual((await readFuseDirectory(fs, "/output")).map(entry => decode(entry.name)), ["input.odt"]);
});

for (const route of ["async", "file"] as const) it(`accepts a header bookmark link through the ${route} API`, async t => {
  const input = fixture("internal-header-element.docx"), fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input]]);
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/input.docx", input);
  const args = ["--convert-to", "odt", "/input.docx"];
  const result = route === "async" ? await runSofficeCli(args, files) : await runSofficeFileCli(args, {filesystem: fs,
    stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(decode(bytes));}}});
  assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : "");
  const nodes = inspect(route === "async" ? files.get("/input.odt")! : await readFuseFile(fs, "/input.odt"));
  assert.deepEqual(nodes.filter(node => node.localName === "a").map(node => [text(node), attr(node, "href")]), [["Open guide", "#Topic"]]);
});

it("streams escaped story anchors while retaining run styles and adjacent plain text", async () => {
  const anchor = "目é".repeat(5000) + '&"<>%41';
  const escaped = anchor.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  const parts = readZipArchiveEntries(fixture("internal-header-element.docx"));
  parts.set("word/parity-header.xml", encode(`<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:r><w:t>Before</w:t></w:r><w:hyperlink w:anchor="${escaped}"><w:r><w:rPr><w:b/><w:color w:val="123456"/></w:rPr><w:t xml:space="preserve">Open </w:t></w:r><w:r><w:rPr><w:i/><w:u w:val="double"/></w:rPr><w:t>guide</w:t></w:r></w:hyperlink><w:hyperlink w:anchor="Topic"/><w:r><w:t>After</w:t></w:r></w:p></w:hdr>`));
  const files = new Map([["/input.docx", createStoredZipArchive(Object.fromEntries(parts))]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const nodes = inspect(files.get("/input.odt")!), header = nodes.find(node => node.localName === "header")!;
  assert.equal(text(header), "BeforeOpen guideAfter");
  const links = [...elements(header)].filter(node => node.localName === "a");
  assert.equal(links.map(text).join(""), "Open guide");
  assert.ok(links.every(link => attr(link, "href") === "#" + anchor));
  const properties = links.flatMap(link => link.children).map(span => nodes.find(node => node.localName === "style" && attr(node, "name") === attr(span, "style-name"))!.children[0]!);
  assert.equal(properties.length, 2);
  assert.equal(attr(properties[0]!, "font-weight"), "bold");
  assert.equal(attr(properties[0]!, "color"), "#123456");
  assert.equal(attr(properties[1]!, "font-style"), "italic");
  assert.equal(attr(properties[1]!, "text-underline-type"), "double");
});

for (const mode of ["output limit", "publish failure", "cancellation"] as const)
it(`keeps internal story link output atomic on ${mode}`, async t => {
  const input = fixture("internal-footer-element.docx"), previous = encode("existing ODT");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode), handles = new Set<unknown>();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.odt", previous);
  let chunks = 0;
  const filesystem = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); handles.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {handles.delete(args[1]); return fs.release(...args);},
    async publish(parent: Parameters<NonNullable<typeof fs.publish>>[0], name: Uint8Array, source: AsyncIterable<Uint8Array>, options: Parameters<NonNullable<typeof fs.publish>>[3]) {
      if (mode === "publish failure") throw failure;
      return fs.publish!(parent, name, (async function* () {
        for await (const bytes of source) {
          chunks++; assert.ok(bytes.length <= 16384);
          if (mode === "cancellation") controller.abort(failure);
          yield bytes;
        }
      })(), options);
    }
  };
  const pending = runSofficeFileCli(["--convert-to", "odt", "/input.docx"], {filesystem, signal: controller.signal,
    ...(mode === "output limit" ? {limits: {maxOutputBytes: 100}} : {}),
    stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(decode(bytes));}}});
  await assert.rejects(pending, error => mode === "output limit" ? error instanceof RangeError && error.message === "Output byte limit exceeded" : error === failure);
  if (mode === "cancellation") assert.ok(chunks > 0);
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  assert.deepEqual(await readFuseFile(fs, "/input.odt"), previous);
  assert.equal(handles.size, 0);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.odt"]);
});
