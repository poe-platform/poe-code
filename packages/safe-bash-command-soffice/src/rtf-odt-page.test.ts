import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import recorded from "./rtf-odt-page-case.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.name === "text:s") return " ".repeat(Number(attr(node, "text:c") ?? 1));
  return node.content.map(part => part.kind === "text" ? part.text : part.kind === "element" ? text(part) : "").join("");
}
function inspect(output: Uint8Array, count: number, paragraphs: readonly string[]) {
  const parts = readZipArchiveEntries(output);
  assert.equal(decode(parts.get("mimetype")), "application/vnd.oasis.opendocument.text");
  const nodes = [...elements(parseXml(decode(parts.get("content.xml")), {retainContent: true}))];
  assert.deepEqual(nodes.filter(node => node.name === "text:page-number" || node.name === "text:page-count").map(node => ({name: node.name, selectPage: attr(node, "text:select-page"), text: text(node)})), Array(count).fill(recorded.fields[0]));
  assert.deepEqual(nodes.filter(node => node.name === "text:p").map(text), paragraphs);
  return nodes;
}
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
const field = String.raw`{\field{\*\fldinst PAGE}{\fldrslt 99}}`;

// Recorded WASM exports retain current-page identity, including after inserting a page.
// Checking both XML and reread text prevents replacing stale 99 with a fixed digit.
for (const mode of ["async", "file", "command"] as const) it(`preserves recorded live RTF PAGE in ODT (${mode})`, async () => {
  const input = encode(recorded.rtf), original = input.slice();
  assert.equal(createHash("sha256").update(input).digest("hex"), recorded.inputSHA256);
  const args = ["--headless", "--convert-to", "odt", "--outdir", "/output", "/source.rtf"];
  let output: Uint8Array;
  if (mode === "async") {
    const files = new Map([["/source.rtf", input]]);
    const result = await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    output = files.get("/output/source.odt")!;
    assert.deepEqual(files.get("/source.rtf"), original);
  } else {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/source.rtf", input);
      const result = mode === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks}) : await createSofficeCommand().execute({
        command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
      assert.equal(result.exitCode, 0);
      output = await readFuseFile(fs, "/output/source.odt");
      assert.deepEqual(await readFuseFile(fs, "/source.rtf"), original);
    } finally {await fs.destroy();}
  }
  inspect(output, 1, recorded.paragraphs);
  if (mode !== "async") return;
  for (const edited of [false, true]) {
    const entries = readZipArchiveEntries(output);
    if (edited) entries.set("content.xml", encode(decode(entries.get("content.xml"))
      .replace("<office:automatic-styles>", '<office:automatic-styles><style:style style:name="InsertedPage" style:family="paragraph"><style:paragraph-properties fo:break-before="page"/></style:style>')
      .replace("<text:p>", '<text:p>INSERTED.</text:p><text:p text:style-name="InsertedPage">')));
    const files = new Map([["/reopen.odt", createStoredZipArchive(Object.fromEntries(entries))]]);
    const result = await runSofficeCli(["--convert-to", "pdf", "/reopen.odt"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const pdf = PdfDocument.load(files.get("/reopen.pdf")!);
    assert.equal(pdf.pageCount, edited ? 2 : 1);
    assert.equal(pdf.getPage(edited ? 1 : 0).extractText().trim(), edited ? recorded.editedPageText : recorded.pageText);
  }
});

it("keeps adjacent PAGE fields, result formatting, literals and opaque fields separate", async () => {
  const input = encode(String.raw`{\rtf1 Before 99 ${field}${field}{\field{\*\fldinst  page \\* MERGEFORMAT }{\fldrslt {\b 9}9}} after 99\par RESET. {\field{\*\fldinst PAGE}{\fldrslt }} {\field{\*\fldinst PAGE \\* ROMAN}{\fldrslt IX}} {\field{\*\fldinst NUMPAGES}{\fldrslt 99}}}`);
  const files = new Map([["/source.rtf", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.rtf"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const nodes = inspect(files.get("/source.odt")!, 4, ["Before 99 111 after 99", "RESET. 1 IX 99"]);
  const bold = nodes.filter(node => node.name === "style:style" && node.children.some(child => attr(child, "fo:font-weight") === "bold")).map(node => attr(node, "style:name"));
  assert.deepEqual(nodes.filter(node => node.name === "text:span" && bold.includes(attr(node, "text:style-name"))).map(text), ["1"]);
});

it("preserves plain text caches and resets field state between inputs", async () => {
  const files = new Map([["/source.rtf", encode(recorded.rtf)], ["/plain.rtf", encode(String.raw`{\rtf1 Literal 99.}`)]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.rtf", "/plain.rtf", "/source.rtf"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  inspect(files.get("/source.odt")!, 1, recorded.paragraphs);
  inspect(files.get("/plain.odt")!, 0, ["Literal 99."]);
  assert.equal((await runSofficeCli(["--convert-to", "txt", "/source.rtf"], files)).exitCode, 0);
  assert.equal(decode(files.get("/source.txt")).trim(), "Value 99.\n\nRESET.");
  const saved = files.get("/source.odt")!.slice();
  assert.equal(runSofficeCliSync(["--convert-to", "odt", "/source.rtf"], files).exitCode, 1);
  assert.deepEqual(files.get("/source.odt"), saved);
});

for (const mode of ["success", "input limit", "output limit", "cancellation", "output open"] as const) it(`cleans up PAGE conversion on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = encode(recorded.rtf), saved = encode("existing output"), handles = new Set<unknown>();
  const tracked = {...fs,
    async open(...args: Parameters<typeof fs.open>) {
      if (args[1]?.access === "write") {
        if (mode === "output open") throw failure;
        if (mode === "cancellation") controller.abort(failure);
      }
      const handle = await fs.open(...args); handles.add(handle); return handle;
    },
    async release(...args: Parameters<typeof fs.release>) {handles.delete(args[1]); return fs.release(...args);},
    async read(...args: Parameters<typeof fs.read>) {assert.ok(args[3] <= 65536); return fs.read(...args);},
    async write(...args: Parameters<NonNullable<typeof fs.write>>) {assert.ok(args[3].length <= 65536); return fs.write!(...args);}
  };
  try {
    await writeFuseFile(fs, "/source.rtf", input); await writeFuseFile(fs, "/source.odt", saved);
    const pending = runSofficeFileCli(["--convert-to", "odt", "/source.rtf"], {filesystem: tracked, signal: controller.signal,
      limits: mode === "input limit" ? {maxInputBytes: 8} : mode === "output limit" ? {maxOutputBytes: 8} : {}, ...sinks});
    if (mode === "success") assert.equal((await pending).exitCode, 0);
    else await assert.rejects(pending, error => mode.endsWith("limit") ? error instanceof RangeError : error === failure);
    assert.deepEqual(await readFuseFile(fs, "/source.rtf"), input);
    const output = await readFuseFile(fs, "/source.odt");
    if (mode === "success") inspect(output, 1, recorded.paragraphs); else assert.deepEqual(output, saved);
    assert.equal(handles.size, 0);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["source.odt", "source.rtf"]);
  } finally {await fs.destroy();}
});
