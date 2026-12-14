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
function source(count: number, explicit: boolean, widths = count === 2 ? [264, 132] : [180, 90, 90], gap = 720) {
  const columns = explicit ? `w:equalWidth="0">${widths.map((width, index) => `<w:col w:w="${width * 20}" w:space="${index + 1 < count ? gap : 0}"/>`).join("")}</w:cols>` : '/>';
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
    // Recorded LibreOffice WASM 2.7.2 relative widths include its mm100 quantization.
    const expected = count === 2 ? [42778, 22757] : [30036, 19114, 16385];
    const widths = columns.children.map(node => Number(attr(node, "rel-width")!.slice(0, -1)));
    assert.deepEqual(widths, expected);
    assert.equal(widths.reduce((a, b) => a + b, 0), 65535);
    for (const [index, node] of columns.children.entries()) {
      const start = index ? 6.35 : 0, end = index + 1 < count ? 6.35 : 0;
      assert.equal(attr(node, "start-indent"), `${start}mm`);
      assert.equal(attr(node, "end-indent"), `${end}mm`);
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

// Recorded LibreOffice WASM 2.7.2 widths and integer-mm100 half-gap controls.
// The 3/121-twip raw half-gaps shifted reread text by 0.05pt; these indents
// matched all 18 reference ODT rereads, including the ordinary gap controls.
for (const [widths, gap, expected, halfGap] of [
  [[132, 264], 720, [22756, 42779], 6.35],
  [[198, 198], 720, [32767, 32768], 6.35],
  [[144, 288], 0, [21845, 43690], 0],
  [[138, 276], 360, [22296, 43239], 3.17],
  [[137.95, 276], 361, [22295, 43240], 3.18],
  [[90, 90, 180], 720, [16383, 19114, 30038], 6.35],
  [[215.95, 216], 1, [32763, 32772], 0.01],
  [[215.9, 216], 2, [32758, 32777], 0.02],
  [[215.85, 216], 3, [32754, 32781], 0.02],
  [[125, 270.15], 737, [21758, 43777], 6.5],
  [[270.15, 125], 737, [43776, 21759], 6.5],
  [[120, 120, 191.9], 1, [18207, 18211, 29117], 0.01],
  [[50, 180, 201.8], 2, [7593, 27321, 30621], 0.02],
  [[140, 140, 139.9], 121, [21695, 22151, 21689], 1.06]
] as const) it(`normalizes explicit ODT columns ${widths.join("/")} with ${gap} twip gaps`, async () => {
  const input = source(widths.length, true, [...widths], gap), original = input.slice();
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const entries = readZipArchiveEntries(files.get("/source.odt")!);
  const nodes = [...elements(parseXml(decode(entries.get("content.xml")), {retainContent: true}))];
  const columns = nodes.find(node => node.localName === "columns")!;
  assert.deepEqual(columns.children.map(node => Number(attr(node, "rel-width")!.slice(0, -1))), expected);
  assert.deepEqual(columns.children.map(node => [attr(node, "start-indent"), attr(node, "end-indent")]), widths.map((_, index) => [`${index ? halfGap : 0}mm`, `${index + 1 < widths.length ? halfGap : 0}mm`]));
  assert.deepEqual(nodes.find(node => node.localName === "section")!.children.map(text), Array.from({length: 70}, (_, i) => `Paragraph ${i}: natural column flow preserves this text.`));
  const styles = [...elements(parseXml(decode(entries.get("styles.xml"))))];
  const page = styles.find(node => node.localName === "page-layout-properties")!;
  assert.equal(attr(page, "margin-left"), "90pt");
  assert.equal(attr(page, "margin-right"), "90pt");
  assert.deepEqual(input, original);
});
