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
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
function inspect(output: Uint8Array) {
  const nodes = [...elements(parseXml(decode(readZipArchiveEntries(output).get("content.xml"))))];
  return nodes.filter(node => node.localName === "p").map(paragraph => {
    const style = nodes.find(node => node.localName === "style" && attr(node, "name") === attr(paragraph, "style-name"))!;
    const properties = style.children.find(node => node.localName === "paragraph-properties")!;
    return {alignment: attr(properties, "text-align"), last: attr(properties, "text-align-last"), single: attr(properties, "justify-single-word")};
  });
}

// The reference LibreOffice WASM 2.7.2 exports distinguish final-line adjustment
// from ordinary justification, and do not expand single words.
for (const alignment of ["left", "center", "right", "both", "distribute"]) for (const length of ["short", "wrap"]) it(`preserves recorded DOCX paragraph alignment: ${alignment}, ${length}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-alignment/odt-paragraph-align-${alignment}-${length}.docx`, import.meta.url)));
  const original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--headless", "--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(input, original);
  const justified = alignment === "both" || alignment === "distribute";
  assert.deepEqual(inspect(files.get("/source.odt")!), [{
    alignment: justified ? "justify" : alignment,
    last: alignment === "distribute" ? "justify" : undefined,
    single: justified ? "false" : undefined
  }]);
});

for (const mode of ["file", "command", "input limit", "output limit", "cancel", "storage", "cancel storage"] as const) it(`keeps justified ODT IO bounded and publication atomic (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = createStoredZipArchive({"word/document.xml": encode('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr><w:jc w:val="distribute"/></w:pPr><w:r><w:t>Distributed words</w:t></w:r></w:p></w:body></w:document>')}), saved = new TextEncoder().encode("previous ODT"), scratch = new Set<unknown>();
  let opened = 0, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes('fo:text-align-last="justify"')) {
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
      assert.deepEqual(inspect(await readFuseFile(backing, "/source.odt")), [{alignment: "justify", last: "justify", single: "false"}]);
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

