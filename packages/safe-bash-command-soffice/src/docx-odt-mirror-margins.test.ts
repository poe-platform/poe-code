import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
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
const source = async (left = 54, enabled = 1) => new Uint8Array(await readFile(new URL(`./fixtures/docx-mirror-margins/binding-page-next-mirror-c1-l${left}-r${144 - left}-v${enabled}-pages.docx`, import.meta.url)));
function inspect(output: Uint8Array, input: Uint8Array, left = 54, enabled = true) {
  const parts = readZipArchiveEntries(output);
  for (const part of ["content.xml", "styles.xml"]) {
    const nodes = [...elements(parseXml(decode(parts.get(part))))];
    const layouts = nodes.filter(node => node.localName === "page-layout");
    assert.ok(layouts.length > 0);
    for (const layout of layouts) {
      assert.equal(attr(layout, "page-usage"), enabled ? "mirrored" : undefined);
      const properties = layout.children.find(node => node.localName === "page-layout-properties")!;
      for (const [name, value] of Object.entries({"margin-left": left, "margin-right": 144 - left, "margin-top": 72, "margin-bottom": 72, "page-width": 612, "page-height": 792})) assert.equal(attr(properties, name), `${value}pt`);
      assert.equal(attr(properties, "margin-gutter"), undefined);
    }
  }
  const content = [...elements(parseXml(decode(parts.get("content.xml")), {retainContent: true}))];
  const original = [...elements(parseXml(decode(readZipArchiveEntries(input).get("word/document.xml")), {retainContent: true}))];
  assert.deepEqual(content.filter(node => node.localName === "p").map(text).filter(Boolean), original.filter(node => node.localName === "p").map(text).filter(Boolean));
  assert.equal(content.filter(node => node.localName === "paragraph-properties" && attr(node, "break-before") === "page").length, 2);
}
for (const left of [54, 90]) for (const enabled of [0, 1]) it(`retains mirrored page usage with ${left}pt left margin, enabled=${enabled}`, async () => {
  const input = await source(left, enabled), original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--headless", "--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  inspect(files.get("/source.odt")!, input, left, Boolean(enabled));
  assert.deepEqual(input, original);
});
for (const flag of [undefined, "", ' w:val="true"', ' w:val="on"', ' w:val="false"', ' w:val="off"']) it(`preserves mirror setting ${flag ?? "absent"}`, async () => {
  const parts = readZipArchiveEntries(await source());
  parts.set("word/settings.xml", encode(`<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${flag === undefined ? "" : `<w:mirrorMargins${flag}/>`}</w:settings>`));
  const input = createStoredZipArchive(Object.fromEntries(parts)), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  inspect(files.get("/source.odt")!, input, 54, flag !== undefined && ![' w:val="false"', ' w:val="off"'].includes(flag));
});
for (const mode of ["file", "command", "input limit", "output limit", "cancel", "storage", "cancel storage"] as const) it(`keeps mirrored-margin ODT IO bounded and publication atomic (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = await source(), saved = new TextEncoder().encode("previous ODT"), scratch = new Set<unknown>();
  let opened = 0, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes("<style:page-layout-properties ")) {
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
      inspect(await readFuseFile(backing, "/source.odt"), input);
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
