import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import cases from "./fixtures/rtf-docx-tables.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
const text = (node: XmlElement) => [...elements(node)].filter(node => node.localName === "t").map(node => node.text).join("");
function inspect(output: Uint8Array) {
  const body = parseXml(decode(readZipArchiveEntries(output).get("word/document.xml")), {retainContent: true}).children.find(node => node.localName === "body")!;
  return {
    order: body.children.filter(node => node.localName !== "sectPr").map(node => node.localName),
    paragraphs: body.children.filter(node => node.localName === "p").map(text),
    tables: body.children.filter(node => node.localName === "tbl").map(table => {
      const properties = table.children.find(node => node.localName === "tblPr");
      return {
        width: Number(attr(properties!.children.find(node => node.localName === "tblW")!, "w")),
        widths: table.children.find(node => node.localName === "tblGrid")!.children.map(node => Number(attr(node, "w"))),
        rows: table.children.filter(node => node.localName === "tr").map(row => row.children.filter(node => node.localName === "tc").map(cell => {
          assert.ok(cell.children.some(node => node.localName === "p"));
          return text(cell);
        })),
        cellWidths: [...elements(table)].filter(node => node.localName === "tcW").map(node => Number(attr(node, "w")))
      };
    })
  };
}
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
async function convert(input: Uint8Array, route: "sync" | "async" | "file" | "command") {
  const fs = createMemoryFuseFileSystem(), files = new Map([["/input.rtf", input]]), original = input.slice();
  const args = ["--headless", "--convert-to", "docx", "--outdir", "/output", "/input.rtf"];
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : "conversion failed");
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
    return route === "sync" || route === "async" ? files.get("/output/input.docx")! : await readFuseFile(fs, "/output/input.docx");
  } finally {await fs.destroy();}
}

// Recorded @matbee/libreoffice-converter 2.7.2 WASM exports,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Preserve the authored
// grid: the reference shortens only the final column by one twip.
for (const route of ["sync", "command"] as const) for (const sample of cases)
it(`preserves recorded ordinary DOCX tables: ${sample.name} (${route})`, async () => {
  const input = encode(sample.rtf);
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  const actual = inspect(await convert(input, route));
  assert.deepEqual(actual.paragraphs, sample.paragraphs);
  assert.deepEqual(actual.order, sample.rows.length ? ["p", "tbl", "p"] : sample.paragraphs.map(() => "p"));
  assert.deepEqual(actual.tables, sample.rows.length ? [{width: sample.widths.reduce((sum, width) => sum + width, 0), widths: sample.widths,
    rows: sample.rows, cellWidths: sample.rows.flatMap(() => sample.widths)}] : []);
});

for (const route of ["async", "file"] as const) it(`exposes editable tables through the ${route} API`, async () => {
  const sample = cases[2]!;
  assert.deepEqual(inspect(await convert(encode(sample.rtf), route)).tables[0]?.rows, sample.rows);
});

for (const route of ["sync", "command"] as const) it(`preserves empty cells, spaces, Unicode and escaped text (${route})`, async () => {
  // Declare the producer so legacy expanded-space compatibility is not selected.
  const input = encode(String.raw`{\rtf1{\*\generator LibreOffice;}Before\par\trowd\trgaph0\trleft0\cellx2160\cellx4320\intbl A  & <B> \u233?\cell\cell\row\pard After}`);
  const actual = inspect(await convert(input, route));
  assert.deepEqual(actual.paragraphs, ["Before", "After"]);
  assert.deepEqual(actual.tables[0]?.rows, [["A  & <B> é", ""]]);
});

it("streams large cells in bounded chunks", async t => {
  const value = "&".repeat(5000) + "<&é> ".repeat(4000), input = encode(String.raw`{\rtf1\trowd\cellx2160\cellx4320 ${value.replaceAll("é", "\\u233?")}\cell END\cell\row}`);
  const read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "read", async function(this: PagedStorage, position: number, size: number) {
    assert.ok(size <= 16384);
    return read.call(this, position, size);
  });
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    return write.call(this, position, bytes);
  });
  assert.deepEqual(inspect(await convert(input, "command")).tables[0]?.rows, [[value, "END"]]);
});

it("cancels table serialization without replacing output or retaining scratch storage", async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error("cancel table");
  const input = encode(cases[1]!.rtf), saved = encode("previous document"), scratch = new Set<unknown>();
  const create = fs.createAnonymous!, release = fs.release, write = PagedStorage.prototype.write;
  let serialized = false;
  const filesystem = {...fs,
    async createAnonymous(...args: Parameters<typeof create>) {const entry = await create(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof release>) {scratch.delete(args[1]); return release(...args);}
  };
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    if (decode(bytes).includes("<w:tc>")) {serialized = true; controller.abort(failure);}
    return write.call(this, position, bytes);
  });
  try {
    await writeFuseFile(fs, "/input.rtf", input); await writeFuseFile(fs, "/input.docx", saved);
    await assert.rejects(runSofficeFileCli(["--convert-to", "docx", "/input.rtf"], {filesystem, signal: controller.signal, ...sinks}), error => error === failure);
    assert.ok(serialized);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), saved);
  } finally {await fs.destroy();}
});
