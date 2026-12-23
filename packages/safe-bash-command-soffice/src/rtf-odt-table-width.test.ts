import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";
import {odtLength} from "./odt-length.js";
import recorded from "./fixtures/rtf-odt-table-width.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const hash = (value: Uint8Array) => createHash("sha256").update(value).digest("hex");
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function text(node: XmlElement): string {return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");}
function inspect(output: Uint8Array) {
  const parts = readZipArchiveEntries(output), root = parseXml(decode(parts.get("content.xml")), {retainContent: true});
  const nodes = [...elements(root)], tables = nodes.filter(node => node.name === "table:table");
  return {parts, root, tables: tables.map(table => {
    const style = nodes.find(node => node.name === "style:style" && attr(node, "style:name") === attr(table, "table:style-name"));
    const properties = style?.children.find(node => node.name === "style:table-properties");
    return {width: properties && odtLength(attr(properties, "style:width")), alignment: properties && attr(properties, "table:align"),
      cells: [...elements(table)].filter(node => node.name === "table:table-row").map(row => row.children.filter(node => node.name === "table:table-cell").map(cell => cell.children.filter(node => node.name === "text:p").map(text)))};
  })};
}
function check(output: Uint8Array, sample: typeof recorded.cases[number]) {
  const actual = inspect(output);
  assert.deepEqual(actual.tables.map(table => table.cells), sample.tables);
  for (const table of actual.tables) {
    assert.equal(table.width, sample.widthPt, "retain authored total width");
    assert.equal(table.alignment, "left", "fixed width must not stretch to the text area");
  }
  // Table and column widths are checked independently. Keep body paragraphs,
  // row/cell ownership, column count and every other ZIP part unchanged.
  const canonical = (node: XmlElement): unknown[] => {
    // Newer exports retain implicit CTL defaults; width ownership is
    // independent of that extra character-style wrapper.
    if (node.name === "style:style" && attr(node, "style:name")?.startsWith("RtfComplexFont")) {
      assert.deepEqual(Object.fromEntries(node.children[0]!.attributes.map(a => [a.name, a.value])), {
        "style:font-size-complex": "12pt", "style:font-family-complex": "Noto Sans", "style:font-style-complex": "normal"
      });
      return [];
    }
    if (node.name === "style:style" && ["table", "table-column"].includes(attr(node, "style:family") ?? "")) return [];
    const attributes = node.attributes.filter(attribute => !["table:table", "table:table-column"].includes(node.name) || attribute.name !== "table:style-name");
    const content = node.content.flatMap(part => part.kind === "element" ? canonical(part) : part.kind === "text" ? [part.text] : []);
    if (node.name === "text:span" && attr(node, "text:style-name")?.startsWith("RtfComplexFont")) return content;
    return node.name === "table:table-column"
      ? Array.from({length: Number(attr(node, "table:number-columns-repeated") ?? 1)}, () => [node.name, attributes.filter(attribute => attribute.name !== "table:number-columns-repeated"), content]).flat()
      : [node.name, attributes, content];
  };
  assert.deepEqual([...actual.parts.keys()].sort(), Object.keys(sample.baselineParts).sort());
  for (const [name, baseline] of Object.entries(sample.baselineParts)) {
    if (name === "content.xml") assert.deepEqual(canonical(actual.root), canonical(parseXml(baseline, {retainContent: true})));
    else assert.equal(hash(actual.parts.get(name)!), baseline, name);
  }
}
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};

// Recorded LibreOffice WASM exports and isolated width-only diagnostics:
// equal columns become pixel-exact; unequal column proportions are separate.
for (const sample of recorded.cases) it(`preserves recorded RTF ODT total table width: ${sample.name}`, async () => {
  const input = encode(sample.rtf), files = new Map([["/input.rtf", input]]);
  assert.equal(hash(input), sample.inputSHA256);
  const result = await runSofficeCli(["--convert-to", "odt", "/input.rtf"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  check(files.get("/input.odt")!, sample);
  assert.equal(hash(files.get("/input.rtf")!), sample.inputSHA256);
});

for (const route of ["file", "command"] as const) it(`preserves total table width through the ${route} API`, async () => {
  const sample = recorded.cases[1]!, input = encode(sample.rtf), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const args = ["--headless", "--convert-to", "odt", "--outdir", "/output", "/input.rtf"];
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0);
    check(await readFuseFile(fs, "/output/input.odt"), sample);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
  } finally {await fs.destroy();}
});

it("keeps distinct widths on successive tables, including a fractional-point width", async () => {
  const input = encode(String.raw`{\rtf1\trowd\cellx1440\intbl A\cell\row\pard Between\par\trowd\cellx1441\cellx4321\intbl B\cell C\cell\row\pard After}`);
  const files = new Map([["/input.rtf", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/input.rtf"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(inspect(files.get("/input.odt")!).tables, [
    {width: 72, alignment: "left", cells: [[["A"]]]},
    {width: 216.05, alignment: "left", cells: [[["B"], ["C"]]]}
  ]);
});

for (const mode of ["success", "input limit", "output limit", "cancel", "output open"] as const)
it(`bounds table-width conversion and releases storage on ${mode}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const sample = recorded.cases[1]!, input = encode(sample.rtf), saved = encode("previous ODT"), handles = new Set<unknown>();
  const fs = {...backing,
    async open(...args: Parameters<typeof backing.open>) {
      if (args[1]?.access === "write") {
        if (mode === "output open") throw failure;
        if (mode === "cancel") controller.abort(failure);
      }
      const handle = await backing.open(...args); handles.add(handle); return handle;
    },
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); handles.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {handles.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 65536); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 65536); return backing.write!(...args);}
  };
  try {
    await writeFuseFile(backing, "/input.rtf", input); await writeFuseFile(backing, "/input.odt", saved);
    const pending = runSofficeFileCli(["--convert-to", "odt", "/input.rtf"], {filesystem: fs, signal: controller.signal,
      limits: mode === "input limit" ? {maxInputBytes: input.length - 1} : mode === "output limit" ? {maxOutputBytes: 1} : {}, ...sinks});
    if (mode === "success") {assert.equal((await pending).exitCode, 0); check(await readFuseFile(backing, "/input.odt"), sample);}
    else {await assert.rejects(pending, error => mode.endsWith("limit") ? error instanceof RangeError : error === failure); assert.deepEqual(await readFuseFile(backing, "/input.odt"), saved);}
    assert.equal(handles.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/input.rtf"), input);
  } finally {await backing.destroy();}
});
