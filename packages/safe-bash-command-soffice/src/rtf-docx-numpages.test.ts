import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import recorded from "./rtf-docx-numpages-case.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function text(node: XmlElement): string {
  return node.content.map(part => part.kind === "text" ? part.text : part.kind === "element" ? text(part) : "").join("");
}
function inspect(output: Uint8Array, fields: readonly string[], paragraphs: readonly string[]) {
  const document = parseXml(decode(readZipArchiveEntries(output).get("word/document.xml")), {retainContent: true});
  const nodes = [...elements(document)];
  assert.deepEqual(nodes.flatMap(node => node.name === "w:fldSimple" ? [attr(node, "w:instr")!.trim()] : node.name === "w:instrText" ? [text(node).trim()] : []), fields);
  assert.deepEqual(nodes.filter(node => node.name === "w:p").map(node => [...elements(node)].filter(child => child.name === "w:t").map(text).join("")), paragraphs);
}
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
const field = String.raw`{\field{\*\fldinst NUMPAGES}{\fldrslt 99}}`;

// Compact expectations from the recorded WASM exports and controlled page insertion.
// Comparing live instructions prevents a fixed replacement of stale 99 from passing.
for (const mode of ["sync", "async", "file", "command"] as const) it(`preserves recorded live RTF NUMPAGES in DOCX (${mode})`, async () => {
  const input = encode(recorded.rtf), original = input.slice();
  assert.equal(createHash("sha256").update(input).digest("hex"), recorded.inputSHA256);
  const args = ["--headless", "--convert-to", "docx", "--outdir", "/output", "/source.rtf"];
  let output: Uint8Array;
  if (mode === "sync" || mode === "async") {
    const files = new Map([["/source.rtf", input]]);
    const result = await (mode === "sync" ? runSofficeCliSync : runSofficeCli)(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    output = files.get("/output/source.docx")!;
    assert.deepEqual(files.get("/source.rtf"), original);
  } else {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/source.rtf", input);
      const result = mode === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks}) : await createSofficeCommand().execute({
        command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
      assert.equal(result.exitCode, 0);
      output = await readFuseFile(fs, "/output/source.docx");
      assert.deepEqual(await readFuseFile(fs, "/source.rtf"), original);
    } finally {await fs.destroy();}
  }
  inspect(output, recorded.fields, recorded.paragraphs);
  if (mode !== "async") return;
  // Reopen the produced DOCX, then insert a page without touching its field.
  for (const edited of [false, true]) {
    const entries = readZipArchiveEntries(output);
    if (edited) entries.set("word/document.xml", encode(decode(entries.get("word/document.xml")).replace("<w:body>", '<w:body><w:p><w:r><w:t>INSERTED.</w:t><w:br w:type="page"/></w:r></w:p>')));
    const files = new Map([["/reopen.docx", createStoredZipArchive(Object.fromEntries(entries))]]);
    const result = await runSofficeCli(["--convert-to", "pdf", "/reopen.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const pdf = PdfDocument.load(files.get("/reopen.pdf")!);
    assert.equal(pdf.pageCount, edited ? 2 : 1);
    assert.equal(pdf.getPage(edited ? 1 : 0).extractText().trim(), (edited ? recorded.editedPageText : recorded.pageText).trim());
  }
});

for (const mode of ["sync", "async"] as const) it(`keeps NUMPAGES boundaries, formatting and opaque fields (${mode})`, async () => {
  const input = encode(String.raw`{\rtf1 Before 99 ${field}${field}{\field{\*\fldinst  numpages \\* MERGEFORMAT }{\fldrslt {\b 9}9}} after 99\par RESET. {\field{\*\fldinst NUMPAGES}{\fldrslt }} {\field{\*\fldinst NUMPAGES \\* ROMAN}{\fldrslt IX}} {\field{\*\fldinst NUMWORDS}{\fldrslt 99}}}`);
  const files = new Map([["/source.rtf", input]]);
  const result = await (mode === "sync" ? runSofficeCliSync : runSofficeCli)(["--convert-to", "docx", "/source.rtf"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const output = files.get("/source.docx")!;
  inspect(output, ["NUMPAGES", "NUMPAGES", "NUMPAGES", "NUMPAGES"], ["Before 99 111 after 99", "RESET. 1 IX 99"]);
  const nodes = [...elements(parseXml(decode(readZipArchiveEntries(output).get("word/document.xml")), {retainContent: true}))];
  assert.deepEqual(nodes.filter(node => node.name === "w:r" && [...elements(node)].some(child => child.name === "w:b")).map(node => [...elements(node)].filter(child => child.name === "w:t").map(text).join("")), ["1"]);
});

for (const mode of ["sync", "async"] as const) it(`keeps PAGE and NUMPAGES distinct across paragraphs and tables (${mode})`, async () => {
  const input = encode(String.raw`{\rtf1 Page {\field{\*\fldinst PAGE}{\fldrslt 99}} of ${field}\par\trowd\cellx3000 ${field}\cell\row\pard After ${field}}`);
  const files = new Map([["/source.rtf", input]]);
  const result = await (mode === "sync" ? runSofficeCliSync : runSofficeCli)(["--convert-to", "docx", "/source.rtf"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  inspect(files.get("/source.docx")!, ["PAGE", "NUMPAGES", "NUMPAGES"], ["Page 1 of 1", "99", "After 1"]);
});

it("keeps cached NUMPAGES results in plain text and resets retained input state", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/source.rtf", encode(recorded.rtf));
    await writeFuseFile(fs, "/plain.rtf", encode(String.raw`{\rtf1 Literal 99.}`));
    assert.equal((await runSofficeFileCli(["--convert-to", "docx", "/source.rtf", "/plain.rtf", "/source.rtf"], {filesystem: fs, ...sinks})).exitCode, 0);
    inspect(await readFuseFile(fs, "/source.docx"), recorded.fields, recorded.paragraphs);
    inspect(await readFuseFile(fs, "/plain.docx"), [], ["Literal 99."]);
    assert.equal((await runSofficeFileCli(["--convert-to", "txt", "/source.rtf"], {filesystem: fs, ...sinks})).exitCode, 0);
    assert.equal(decode(await readFuseFile(fs, "/source.txt")).trim(), "Value 99.\n\nRESET.");
  } finally {await fs.destroy();}
});

for (const mode of ["success", "output limit", "cancellation", "publication failure"] as const) it(`cleans up NUMPAGES conversion on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = encode(recorded.rtf), saved = encode("existing output"), handles = new Set<unknown>();
  const tracked = {...fs,
    async publish(...args: Parameters<NonNullable<typeof fs.publish>>) {
      if (mode === "publication failure") throw failure;
      if (mode === "cancellation") controller.abort(failure);
      return fs.publish!(...args);
    },
    async open(...args: Parameters<typeof fs.open>) {
      const handle = await fs.open(...args); handles.add(handle); return handle;
    },
    async release(...args: Parameters<typeof fs.release>) {handles.delete(args[1]); return fs.release(...args);},
    async read(...args: Parameters<typeof fs.read>) {assert.ok(args[3] <= 65536); return fs.read(...args);},
    async write(...args: Parameters<NonNullable<typeof fs.write>>) {assert.ok(args[3].length <= 65536); return fs.write!(...args);}
  };
  try {
    await writeFuseFile(fs, "/source.rtf", input); await writeFuseFile(fs, "/source.docx", saved);
    const pending = runSofficeFileCli(["--convert-to", "docx", "/source.rtf"], {filesystem: tracked, signal: controller.signal,
      limits: mode === "output limit" ? {maxOutputBytes: 8} : {}, ...sinks});
    if (mode === "success") assert.equal((await pending).exitCode, 0);
    else await assert.rejects(pending, error => mode === "output limit" ? error instanceof RangeError : error === failure);
    assert.deepEqual(await readFuseFile(fs, "/source.rtf"), input);
    const output = await readFuseFile(fs, "/source.docx");
    if (mode === "success") inspect(output, recorded.fields, recorded.paragraphs); else assert.deepEqual(output, saved);
    assert.equal(handles.size, 0);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.rtf"]);
  } finally {await fs.destroy();}
});
