import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";
import {odtLength} from "./odt-length.js";
import cases from "./fixtures/rtf-odt-columns.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const attr = (node: XmlElement | undefined, name: string) => node?.attributes.find(attribute => attribute.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function text(node: XmlElement): string {
  return node.name === "text:s" ? " ".repeat(Number(attr(node, "text:c") ?? 1))
    : node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
function inspect(bytes: Uint8Array) {
  const nodes = [...elements(parseXml(decode(readZipArchiveEntries(bytes).get("content.xml")), {retainContent: true}))];
  const styles = new Map(nodes.filter(node => node.name === "style:style").map(node => [attr(node, "style:name"), node]));
  const tables = nodes.filter(node => node.name === "table:table");
  return {
    paragraphs: nodes.filter(node => node.name === "text:p").map(text),
    tables: tables.map(table => table.children.filter(node => node.name === "table:table-row")
      .map(row => row.children.filter(node => node.name === "table:table-cell").map(cell => cell.children.map(text)))),
    widths: tables.map(table => {
      const columns = table.children.filter(node => node.name === "table:table-column"), count = columns.reduce((sum, column) => sum + Number(attr(column, "table:number-columns-repeated") ?? 1), 0);
      const total = odtLength(attr(styles.get(attr(table, "table:style-name"))?.children.find(node => node.name === "style:table-properties"), "style:width"));
      return columns.flatMap(column => {
        const properties = styles.get(attr(column, "table:style-name"))?.children.find(node => node.name === "style:table-column-properties");
        const declared = attr(properties, "style:column-width"), width = declared === undefined ? total / count : odtLength(declared);
        return Array(Number(attr(column, "table:number-columns-repeated") ?? 1)).fill(width) as number[];
      });
    }),
    totals: tables.map(table => attr(styles.get(attr(table, "table:style-name"))?.children.find(node => node.name === "style:table-properties"), "style:width"))
  };
}
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
async function convert(input: Uint8Array, route: "bytes" | "file" | "command" = "bytes") {
  const fs = createMemoryFuseFileSystem(), files = new Map([["/input.rtf", input]]), original = input.slice();
  const args = ["--headless", "--convert-to", "odt", "--outdir", "/output", "/input.rtf"];
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const result = route === "bytes" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : "conversion failed");
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
    return route === "bytes" ? files.get("/output/input.odt")! : await readFuseFile(fs, "/output/input.odt");
  } finally {await fs.destroy();}
}

// Recorded LibreOffice WASM 2.7.2 exports/rereads, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Source-derived width+column
// diagnostics match direct RTF pixels at 72/144/288 DPI. Preserve the exact
// source widths; the reference's final-edge one-twip rounding is out of scope.
for (const sample of cases) it(`preserves recorded RTF ODT column widths and cell ownership: ${sample.name}`, async () => {
  const input = encode(sample.rtf);
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  const output = await convert(input), actual = inspect(output);
  assert.deepEqual(actual.paragraphs, sample.paragraphs);
  assert.deepEqual(actual.tables, sample.tables);
  assert.deepEqual(actual.widths, sample.columnWidths.length ? [sample.columnWidths] : []);
  assert.deepEqual(actual.totals, sample.columnWidths.length ? [`${sample.columnWidths.reduce((sum, width) => sum + width, 0)}pt`] : []);
  if (!sample.columnWidths.length) return;
  const files = new Map([["/output.odt", output]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/output.odt"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const pdf = PdfDocument.load(files.get("/output.pdf")!);
  assert.equal(pdf.pageCount, 1);
  const {glyphs} = pdf.getPage(0).evaluateDisplayList(), rendered = glyphs.map(glyph => glyph.unicode).join("");
  assert.equal(rendered, sample.paragraphs.join(""));
  for (const row of [1, 2]) {
    const left = glyphs[rendered.indexOf(`R${row}C1.`)]!, right = glyphs[rendered.indexOf(`R${row}C2.`)]!;
    assert.ok(Math.abs(right.matrix[4] - left.matrix[4] - sample.columnWidths[0]!) < 0.001, "reread preserves recorded column origins");
    assert.equal(left.baselineY, right.baselineY);
  }
});

for (const route of ["file", "command"] as const) it(`preserves unequal RTF ODT columns through the ${route} API`, async () => {
  const sample = cases[2]!, actual = inspect(await convert(encode(sample.rtf), route));
  assert.deepEqual(actual, {paragraphs: sample.paragraphs, tables: sample.tables, widths: [[72, 216]], totals: ["288pt"]});
});

it("keeps distinct grids with the same total width and fractional-point columns", async () => {
  const input = encode(String.raw`{\rtf1 BEFORE.\par\trowd\cellx1440\cellx5760\intbl A\cell B\cell\row\pard BETWEEN.\par\trowd\cellx4320\cellx5760\intbl C\cell D\cell\row\pard BETWEEN.\par\trowd\cellx1441\cellx4321\intbl E\cell F\cell\row\pard AFTER.\par}`);
  const actual = inspect(await convert(input));
  assert.deepEqual(actual.widths, [[72, 216], [216, 72], [72.05, 144]]);
  assert.deepEqual(actual.totals, ["288pt", "288pt", "216.05pt"]);
  assert.deepEqual(actual.paragraphs, ["BEFORE.", "A", "B", "BETWEEN.", "C", "D", "BETWEEN.", "E", "F", "AFTER."]);
});

for (const mode of ["input limit", "output limit", "cancellation", "write failure"] as const) it(`keeps unequal-column ODT conversion atomic on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = encode(cases[2]!.rtf), saved = encode("previous ODT"), scratch = new Set<unknown>();
  let reached = false;
  const tracked = {...fs,
    async open(...args: Parameters<typeof fs.open>) {
      if (args[1]?.access === "write") {
        reached = true;
        if (mode === "cancellation") controller.abort(failure);
        if (mode === "write failure") throw failure;
      }
      return fs.open(...args);
    },
    async read(...args: Parameters<typeof fs.read>) {assert.ok(args[3] <= 65536); return fs.read(...args);},
    async write(...args: Parameters<NonNullable<typeof fs.write>>) {assert.ok(args[3].length <= 65536); return fs.write!(...args);},
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);}
  };
  try {
    await writeFuseFile(fs, "/input.rtf", input); await writeFuseFile(fs, "/input.odt", saved);
    const pending = runSofficeFileCli(["--convert-to", "odt", "/input.rtf"], {filesystem: tracked, signal: controller.signal,
      limits: mode === "input limit" ? {maxInputBytes: input.length - 1} : mode === "output limit" ? {maxOutputBytes: 1} : {}, stdout: sinks.stdout, stderr: {async write() {}}});
    if (mode === "input limit" || mode === "output limit") await assert.rejects(pending, RangeError);
    else {await assert.rejects(pending, error => error === failure); assert.ok(reached);}
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), saved);
  } finally {await fs.destroy();}
});
