import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/odt-encoded-page-count.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
async function convert(input: Uint8Array, route: "command" | "file" | "async" | "sync", filter = "txt:Text (encoded):UTF8") {
  const args = ["--headless", "--convert-to", filter, "--outdir", "/output", "/input.odt"], original = input.slice();
  if (route === "async" || route === "sync") {
    const files = new Map([["/input.odt", input]]);
    const result = await (route === "sync" ? runSofficeCliSync : runSofficeCli)(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.odt"), original);
    return files.get("/output/input.txt")!;
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/output")).map(entry => new TextDecoder().decode(entry.name)), ["input.txt"]);
    return await readFuseFile(fs, "/output/input.txt");
  } finally {await fs.destroy();}
}

for (const sample of reference.cases) it(`evaluates encoded total pages from recorded ${sample.input}`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/${sample.input}`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  assert.deepEqual(await convert(input, "command", "txt:Text:UTF8"), encode(sample.expected));
  assert.deepEqual(await convert(input, "command"), encode(sample.expected));
});

for (const route of ["file", "async"] as const) it(`evaluates the final total on both pages through ${route}`, async t => {
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384, `unbounded write: ${bytes.length}`);
    return write.call(this, position, bytes);
  });
  const input = new Uint8Array(await readFile(new URL("./fixtures/odt-rtf-two-pagecount.odt", import.meta.url)));
  assert.deepEqual(await convert(input, route), encode("\uFEFFTotal: 2\nTotal: 2\n"));
});

function document(body: string, small = false) {
  const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"';
  return createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${ns}><office:automatic-styles><style:style style:name="Break" style:family="paragraph"><style:paragraph-properties fo:break-before="page"/></style:style></office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`),
    ...(small ? {"styles.xml": encode(`<office:document-styles ${ns}><office:automatic-styles><style:page-layout style:name="Small"><style:page-layout-properties fo:page-width="300pt" fo:page-height="80pt" fo:margin="20pt"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Standard" style:page-layout-name="Small"/></office:master-styles></office:document-styles>`)} : {})
  });
}

it("evaluates empty and nested totals in paragraphs and cells while preserving other text", async () => {
  const input = document('<text:p>Total:<text:page-count/> Nested:<text:span><text:page-count><text:span>99</text:span></text:page-count></text:span> Current:<text:page-number>1</text:page-number> Literal:99 &amp; café</text:p><table:table><table:table-row><table:table-cell><text:p>Cell:<text:page-count></text:page-count></text:p></table:table-cell></table:table-row></table:table><text:p text:style-name="Break">Final</text:p>');
  assert.deepEqual(await convert(input, "command"), encode("\uFEFFTotal:2 Nested:2 Current:1 Literal:99 & café\nCell:2\nFinal\n"));
});

it("uses automatic pagination and the final multi-digit total", async () => {
  const input = document(Array.from({length: 30}, () => '<text:p>Total:<text:page-count>99</text:page-count> Literal:99</text:p>').join(""), true);
  assert.deepEqual(await convert(input, "command"), encode("\uFEFF" + Array(30).fill("Total:10 Literal:99").join("\n") + "\n"));
});

it("preserves ordinary text and explicit encoding options", async () => {
  assert.deepEqual(await convert(document("<text:p>99 &amp; café</text:p><text:p>Ordinary</text:p>"), "sync"), encode("\uFEFF99 & café\nOrdinary\n"));
  assert.deepEqual(await convert(document("<text:p>Total:<text:page-count>99</text:page-count></text:p>"), "command", "txt:Text (encoded):UNICODE,CRLF"), new Uint8Array(Buffer.from("\uFEFFTotal:1\r\n", "utf16le")));
});

it("rejects synchronous total-page layout without publishing stale values", () => {
  const input = document('<text:p>Total:<text:page-count>99</text:page-count></text:p>'), previous = encode("previous TXT");
  const files = new Map([["/input.odt", input.slice()], ["/input.txt", previous]]);
  const result = runSofficeCliSync(["--convert-to", "txt:Text (encoded):UTF8", "/input.odt"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("requires the asynchronous runSofficeCli API"));
  assert.deepEqual(files.get("/input.odt"), input);
  assert.deepEqual(files.get("/input.txt"), previous);
});

for (const mode of ["cancel", "input-limit", "output-limit"] as const) it(`keeps encoded total-page conversion atomic on ${mode}`, async t => {
  const input = document('<text:p>Total:<text:page-count>99</text:page-count></text:p>'), previous = encode("previous TXT");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error("cancel total-page conversion");
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    if (mode === "cancel") controller.abort(failure);
    return write.call(this, position, bytes);
  });
  try {
    await writeFuseFile(fs, "/input.odt", input);
    await writeFuseFile(fs, "/input.txt", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "txt:Text (encoded):UTF8", "/input.odt"], {
      filesystem: fs, signal: controller.signal,
      limits: mode === "output-limit" ? {maxOutputBytes: 5} : mode === "input-limit" ? {maxInputBytes: input.length - 1} : {},
      stdout: {async write() {}}, stderr: {async write() {}}
    }), error => mode === "cancel" ? error === failure : error instanceof RangeError);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.txt"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.txt"]);
  } finally {await fs.destroy();}
});
