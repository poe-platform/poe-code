import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli} from "./index.js";
import {odtLength} from "./odt-length.js";
import {RetainedOfficeBlocks} from "./retained-office-blocks.js";
import reference from "./fixtures/word-character-grid/reference.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
function nodes(bytes: Uint8Array, part: string) {
  return [...elements(parseXml(new TextDecoder().decode(readZipArchiveEntries(bytes).get(part))))];
}
const fixture = async (name: string) => new Uint8Array(await readFile(new URL(`./fixtures/word-character-grid/${name}`, import.meta.url)));
async function convert(input: Uint8Array) {
  const fs = createMemoryFuseFileSystem(), original = input.slice();
  let stderr = "";
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = await createSofficeCommand().execute({fs, cwd: "/", signal: new AbortController().signal,
      command: "soffice", env: {}, ...createCommandArguments(["--headless", "--convert-to", "odt", "/input.docx"]), stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.odt"]);
    return await readFuseFile(fs, "/input.odt");
  } finally {await fs.destroy();}
}
function grid(properties: XmlElement) {
  const mode = attr(properties, "layout-grid-mode") ?? "none";
  const twips = (name: string) => Math.round(odtLength(attr(properties, `layout-grid-${name}`)!) * 20);
  return {mode, ...(mode === "none" ? {} : {
    lines: attr(properties, "layout-grid-lines"), height: twips("base-height"), ruby: twips("ruby-height"),
    ...(mode === "both" ? {width: twips("base-width"), snap: attr(properties, "layout-grid-snap-to")} : {})
  })};
}

// The existing fixtures are recorded Matbee LibreOffice WASM 2.7.2 exports.
for (const sample of reference.cases) it(`exports the recorded effective ODT character grid: ${sample.name}`, async () => {
  const input = await fixture(`${sample.name}.docx`), odt = await convert(input);
  const expected = nodes(await fixture(`${sample.name}.odt`), "styles.xml");
  const styles = nodes(odt, "styles.xml"), content = nodes(odt, "content.xml");
  const layout = styles.find(node => node.localName === "page-layout")!;
  const properties = layout.children.find(node => node.localName === "page-layout-properties")!;
  const referenceLayout = expected.find(node => node.localName === "page-layout")!;
  assert.deepEqual(grid(properties), grid(referenceLayout.children.find(node => node.localName === "page-layout-properties")!));
  const master = styles.find(node => node.localName === "master-page" && attr(node, "name") === "Standard")!;
  assert.equal(attr(master, "page-layout-name"), attr(layout, "name"));
  if (grid(properties).mode !== "none") {
    assert.equal(attr(styles.find(node => node.localName === "default-page-layout")!.children[0]!, "layout-grid-standard-mode"), "true");
    assert.equal(attr(properties, "layout-grid-display"), "false");
    assert.equal(attr(properties, "layout-grid-print"), "false");
  }
  const text = nodes(input, "word/document.xml").filter(node => node.localName === "t").map(node => node.text).join("");
  assert.equal(content.filter(node => node.localName === "p").flatMap(node => [...elements(node)]).map(node => node.text).join(""), text);
  assert.ok(content.filter(node => node.localName === "text-properties").every(node => attr(node, "letter-spacing") === undefined));
});

const ns = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const section = (mode: string, spacing: number) => `<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1440" w:right="1440"/><w:docGrid w:type="${mode}" w:linePitch="480" w:charSpace="${spacing}"/></w:sectPr>`;
function document(body: string, styles = "") {
  return createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="${ns}"><w:body>${body}</w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles xmlns:w="${ns}">${styles}</w:styles>`)});
}

it("binds page styles when only character width or snapping changes and when grids become inactive", async () => {
  const settings = [["linesAndChars", 16384], ["linesAndChars", 32768], ["snapToChars", 32768], ["snapToChars", 18432], ["snapToChars", 0], ["default", 32768]] as const;
  const body = settings.map(([mode, spacing], index) => `<w:p><w:pPr>${index + 1 < settings.length ? section(mode, spacing) : ""}</w:pPr><w:r><w:t>Section ${index}</w:t></w:r></w:p>${index + 1 === settings.length ? section(mode, spacing) : ""}`).join("");
  const odt = await convert(document(body)), content = nodes(odt, "content.xml"), styles = nodes(odt, "styles.xml");
  const grids = content.filter(node => node.localName === "p").map(paragraph => {
    const style = content.find(node => node.localName === "style" && attr(node, "name") === attr(paragraph, "style-name"))!;
    const master = styles.find(node => node.localName === "master-page" && attr(node, "name") === attr(style, "master-page-name"))!;
    const layout = styles.find(node => node.localName === "page-layout" && attr(node, "name") === attr(master, "page-layout-name"))!;
    return grid(layout.children.find(node => node.localName === "page-layout-properties")!);
  });
  assert.deepEqual(grids.map(value => [value.mode, value.width, value.snap]), [
    ["both", 320, "false"], ["both", 400, "false"], ["both", 400, "true"], ["both", 330, "true"], ["line", undefined, undefined], ["none", undefined, undefined]
  ]);
});

it("exports character width using the default Asian font height, including inherited Normal styles", async () => {
  for (const [styles, spacing] of [
    ["", 32768],
    ['<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:rPr><w:sz w:val="26"/></w:rPr></w:style>', 28672],
    ['<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:basedOn w:val="Base"/></w:style><w:style w:type="paragraph" w:styleId="Base"><w:rPr><w:sz w:val="28"/></w:rPr></w:style>', 24576]
  ] as const) {
    const odt = await convert(document(`<w:p><w:r><w:rPr><w:sz w:val="40"/></w:rPr><w:t>中文</w:t></w:r></w:p>${section("snapToChars", spacing)}`, styles));
    const layout = nodes(odt, "styles.xml").find(node => node.localName === "page-layout")!;
    assert.equal(grid(layout.children.find(node => node.localName === "page-layout-properties")!).width, 400);
  }
});

it("keeps character-grid export intact across UTF-8 stream boundaries", async t => {
  const input = await fixture("snap8.docx"), expected = await convert(input), stream = RetainedOfficeBlocks.prototype.streamBlock;
  t.mock.method(RetainedOfficeBlocks.prototype, "streamBlock", async function* (this: RetainedOfficeBlocks, ...args: Parameters<typeof stream>) {
    for await (const bytes of stream.apply(this, args)) for (let offset = 0; offset < bytes.length; offset += 2) yield bytes.subarray(offset, offset + 2);
  });
  assert.deepEqual(await convert(input), expected);
});

for (const failure of ["cancellation", "storage", "output limit"] as const)
  it(`preserves input and existing output, releasing character-grid scratch on ${failure}`, async t => {
    const input = await fixture("snap8.docx"), previous = encode("existing ODT"), backing = createMemoryFuseFileSystem(), controller = new AbortController();
    const scratch = new Set<unknown>(), write = PagedStorage.prototype.write;
    let gridWritten = false;
    t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
      assert.ok(bytes.length <= 16384);
      if (new TextDecoder().decode(bytes).includes('style:layout-grid-mode="both"')) {
        gridWritten = true;
        if (failure === "cancellation") controller.abort();
        if (failure === "storage") throw new Error("grid storage failed");
      }
      return write.call(this, position, bytes);
    });
    const fs = {...backing,
      async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
      async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);}
    };
    try {
      await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.odt", previous);
      const operation = runSofficeFileCli(["--convert-to", "odt", "/input.docx"], {filesystem: fs, signal: controller.signal,
        limits: failure === "output limit" ? {maxOutputBytes: 10} : {}, stdout: {async write() {}}, stderr: {async write() {}}});
      if (failure === "storage") assert.equal((await operation).exitCode, 1);
      else await assert.rejects(operation, failure === "cancellation" ? {name: "AbortError"} : {message: "Output byte limit exceeded"});
      assert.ok(gridWritten);
      assert.equal(scratch.size, 0);
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
      assert.deepEqual(await readFuseFile(fs, "/input.odt"), previous);
    } finally {await fs.destroy();}
  });
