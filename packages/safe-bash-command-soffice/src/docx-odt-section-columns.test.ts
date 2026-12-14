import assert from "node:assert/strict";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.localName === "s") return " ".repeat(Number(attr(node, "c") ?? 1));
  if (node.localName === "tab") return "\t";
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
function source(count: number, explicit: boolean) {
  const widths = count === 2 ? [264, 132] : [180, 90, 90];
  const columns = explicit ? `w:equalWidth="0">${widths.map((width, index) => `<w:col w:w="${width * 20}" w:space="${index + 1 < count ? 720 : 0}"/>`).join("")}</w:cols>` : '/>';
  return createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${Array.from({length: 70}, (_, i) => `<w:p><w:r><w:t>Paragraph ${i}: natural column flow preserves this text.</w:t></w:r></w:p>`).join("")}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:left="1800" w:right="1800" w:top="1440" w:bottom="1440"/><w:cols w:num="${count}" w:space="720" ${columns}</w:sectPr></w:body></w:document>`)});
}
function inspect(output: Uint8Array, count: number, explicit: boolean) {
  const nodes = [...elements(parseXml(decode(readZipArchiveEntries(output).get("content.xml")), {retainContent: true}))];
  const section = nodes.find(node => node.localName === "section");
  if (count === 1) {assert.equal(section, undefined); return;}
  assert.ok(section, "Body must retain its editable column section");
  const style = nodes.find(node => node.localName === "style" && attr(node, "name") === attr(section, "style-name"))!;
  assert.equal(attr(style, "family"), "section");
  const properties = style.children.find(node => node.localName === "section-properties")!;
  assert.equal(attr(properties, "dont-balance-text-columns"), "true");
  const columns = properties.children.find(node => node.localName === "columns")!;
  assert.equal(attr(columns, "column-count"), String(count));
  assert.equal(attr(columns, "column-gap"), explicit ? undefined : "36pt");
  if (explicit) {
    const expected = count === 2 ? [264, 132] : [180, 90, 90];
    const widths = columns.children.map(node => Number(attr(node, "rel-width")!.slice(0, -1)));
    const total = widths.reduce((a, b) => a + b, 0);
    for (const [index, node] of columns.children.entries()) {
      const start = index ? 18 : 0, end = index + 1 < count ? 18 : 0;
      assert.equal(attr(node, "start-indent"), `${start}pt`);
      assert.equal(attr(node, "end-indent"), `${end}pt`);
      assert.ok(Math.abs(widths[index]! / total * 432 - start - end - expected[index]!) < 0.01);
    }
  }
  assert.deepEqual(section.children.map(text), Array.from({length: 70}, (_, i) => `Paragraph ${i}: natural column flow preserves this text.`));
}
for (const count of [2, 3]) for (const explicit of [false, true]) it(`retains ${count} ${explicit ? "explicit" : "equal"} body columns`, async () => {
  const input = source(count, explicit), original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  inspect(files.get("/source.odt")!, count, explicit);
  assert.deepEqual(input, original);
});
it("keeps single-column bodies unwrapped", async () => {
  const files = new Map([["/source.docx", source(1, false)]]);
  assert.equal((await runSofficeCli(["--convert-to", "odt", "/source.docx"], files)).exitCode, 0);
  inspect(files.get("/source.odt")!, 1, false);
});
for (const mode of ["file", "command", "input limit", "output limit", "cancel", "storage", "cancel storage"] as const) it(`retains body columns with bounded IO and atomic output (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = source(3, true);
  const saved = encode("previous ODT"), scratch = new Set<unknown>();
  let opened = 0, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes("<style:columns ")) {
      if (mode === "storage") throw failure;
      if (mode === "cancel storage") controller.abort(failure);
    }
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {
      const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); opened++; return entry;
    },
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
      if (mode === "cancel") controller.abort(failure);
      return backing.publish!(...args);
    }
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
      inspect(await readFuseFile(backing, "/source.odt"), 3, true);
    } else {
      if (mode === "storage") {
        assert.equal((await pending).exitCode, 1);
        assert.ok(diagnostic.includes("conversion failed: storage"), diagnostic);
      } else await assert.rejects(async () => await pending, error => mode === "cancel" || mode === "cancel storage" ? error === failure : error instanceof RangeError);
      assert.deepEqual(await readFuseFile(backing, "/source.odt"), saved);
    }
    if (mode !== "input limit") assert.ok(opened > 0);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await backing.destroy();}
});
