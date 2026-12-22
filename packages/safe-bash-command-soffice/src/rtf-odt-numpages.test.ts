import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import cases from "./fixtures/rtf-odt-numpages.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.name === "text:s") return " ".repeat(Number(node.attributes.find(attribute => attribute.name === "text:c")?.value ?? 1));
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
function inspect(output: Uint8Array) {
  const nodes = [...elements(parseXml(decode(readZipArchiveEntries(output).get("content.xml")), {retainContent: true}))];
  return {
    fields: nodes.filter(node => node.name === "text:page-count" || node.name === "text:page-number").map(node => ({name: node.localName, cache: text(node)})),
    paragraphs: nodes.filter(node => node.name === "text:p").map(text)
  };
}
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
async function convert(input: Uint8Array, route: "bytes" | "file" | "command") {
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

// Recorded LibreOffice WASM 2.7.2 exports and rereads, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. NUMPAGES is a live page-count,
// recalculated from stale 99 to 1, then 2 after inserting a page.
for (const sample of cases) it(`retains recorded editable ODT NUMPAGES: ${sample.name}`, async () => {
  const input = encode(sample.rtf);
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  const output = await convert(input, "bytes");
  assert.deepEqual(inspect(output), {fields: sample.fields.map(name => ({name, cache: "1"})), paragraphs: sample.paragraphs});
  if (!sample.editedPages) return;
  const parts = readZipArchiveEntries(output), xml = decode(parts.get("content.xml"));
  parts.set("content.xml", encode(xml.replace("</office:automatic-styles>", '<style:style style:name="InsertedPage" style:family="paragraph"><style:paragraph-properties fo:break-before="page"/></style:style></office:automatic-styles>')
    .replace("<text:p>", '<text:p text:style-name="InsertedPage">').replace("<office:text>", "<office:text><text:p>INSERTED.</text:p>")));
  const files = new Map([["/edited.odt", createStoredZipArchive(Object.fromEntries(parts))]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/edited.odt"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const pdf = PdfDocument.load(files.get("/edited.pdf")!);
  assert.equal(pdf.pageCount, sample.editedPages.length);
  assert.equal(pdf.getPage(1).evaluateDisplayList().glyphs.map(glyph => glyph.unicode).join(""), sample.editedPages[1]!.join(""));
});

for (const route of ["file", "command"] as const) it(`exposes live ODT NUMPAGES through the ${route} API`, async () => {
  assert.deepEqual(inspect(await convert(encode(cases[1]!.rtf), route)), {
    fields: [{name: "page-count", cache: "1"}], paragraphs: cases[1]!.paragraphs
  });
});

it("keeps adjacent NUMPAGES fields, split and empty caches, and literal digits separate", async () => {
  const input = encode(String.raw`{\rtf1 Before {\field{\*\fldinst numpages \\* MERGEFORMAT}{\fldrslt {\b 9}9}}{\field{\*\fldinst NUMPAGES}{\fldrslt }}99\par\plain RESET.}`);
  const output = await convert(input, "bytes");
  assert.deepEqual(inspect(output), {
    fields: [{name: "page-count", cache: "1"}, {name: "page-count", cache: "1"}], paragraphs: ["Before 1199", "RESET."]
  });
  const root = parseXml(decode(readZipArchiveEntries(output).get("content.xml")), {retainContent: true});
  const nodes = [...elements(root)], weights: (string | undefined)[] = [];
  const visit = (node: XmlElement, weight?: string) => {
    const name = node.attributes.find(attribute => attribute.name === "text:style-name")?.value;
    const style = nodes.find(node => node.name === "style:style" && node.attributes.some(attribute => attribute.name === "style:name" && attribute.value === name));
    weight = style?.children.find(node => node.name === "style:text-properties")?.attributes.find(attribute => attribute.name === "fo:font-weight")?.value ?? weight;
    if (node.name === "text:page-count") weights.push(weight);
    for (const child of node.children) visit(child, weight);
  };
  visit(root);
  assert.deepEqual(weights, ["bold", undefined]);
});

it("keeps unsupported number formats and other field instructions opaque", async () => {
  const input = encode(String.raw`{\rtf1 {\field{\*\fldinst NUMPAGES \\* roman}{\fldrslt ix}} {\field{\*\fldinst NUMPAGES ${"x".repeat(256)}}{\fldrslt 77}} {\field{\*\fldinst SECTIONPAGES}{\fldrslt 88}}}`);
  assert.deepEqual(inspect(await convert(input, "bytes")), {fields: [], paragraphs: ["ix 77 88"]});
});

it("preserves NUMPAGES boundaries at paragraph ends and after a table", async () => {
  const field = String.raw`{\field{\*\fldinst NUMPAGES}{\fldrslt 99}}`;
  const input = encode(String.raw`{\rtf1 ${field}\par\trowd\cellx3000 ${field}\cell\row\pard After ${field}}`);
  assert.deepEqual(inspect(await convert(input, "bytes")), {
    fields: [{name: "page-count", cache: "1"}, {name: "page-count", cache: "1"}], paragraphs: ["1", "99", "After 1"]
  });
});

it("keeps cached NUMPAGES text in plain text and HTML exports", async () => {
  for (const target of ["txt", "html"]) {
    const files = new Map([["/input.rtf", encode(cases[1]!.rtf)]]);
    const result = await runSofficeCli(["--convert-to", target, "/input.rtf"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.ok(decode(files.get(`/input.${target}`)).includes("99"), target);
  }
});

it("rejects synchronous ODT conversion without publishing output", () => {
  const input = encode(cases[1]!.rtf), saved = encode("previous ODT"), files = new Map([["/input.rtf", input], ["/input.odt", saved]]);
  const result = runSofficeCliSync(["--convert-to", "odt", "/input.rtf"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("asynchronous runSofficeCli API"));
  assert.deepEqual([...files], [["/input.rtf", input], ["/input.odt", saved]]);
});

for (const mode of ["input limit", "output limit", "cancellation", "write failure"] as const) it(`keeps ODT NUMPAGES conversion atomic on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = encode(cases[1]!.rtf), saved = encode("previous ODT"), scratch = new Set<unknown>();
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
