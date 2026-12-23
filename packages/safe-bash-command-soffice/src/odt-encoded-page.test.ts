import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/odt-encoded-page.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const args = ["--headless", "--convert-to", "txt:Text (encoded):UTF8", "/input.odt"];
const document = (body: string) => createStoredZipArchive({"content.xml": encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"><office:automatic-styles><style:style style:name="Break" style:family="paragraph"><style:paragraph-properties fo:break-before="page"/></style:style></office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`)});

for (const sample of reference.cases) it(`expands recorded ODT encoded page fields: ${sample.name}`, async () => {
  const input = new Uint8Array(Buffer.from(sample.inputBase64, "base64")), original = input.slice();
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
      signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}
    });
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.txt"), encode(sample.expected));
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
  } finally {await fs.destroy();}
});

for (const route of ["file", "async"] as const) it(`expands encoded page fields through the ${route} API with bounded storage`, async t => {
  const sample = reference.cases[1]!, input = new Uint8Array(Buffer.from(sample.inputBase64, "base64"));
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384, `unbounded write: ${bytes.length}`);
    return write.call(this, position, bytes);
  });
  if (route === "async") {
    const files = new Map([["/input.odt", input.slice()]]);
    const result = await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.txt"), encode(sample.expected));
    assert.deepEqual(files.get("/input.odt"), input);
  } else {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.odt", input);
      const result = await runSofficeFileCli(args, {filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}}});
      assert.equal(result.exitCode, 0);
      assert.deepEqual(await readFuseFile(fs, "/input.txt"), encode(sample.expected));
      assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.txt"]);
    } finally {await fs.destroy();}
  }
});

it("resolves nested fields after Unicode text before applying charset and line endings", async () => {
  const input = document('<text:p>Ω<text:span><text:page-number>99</text:page-number></text:span> literal 99<text:line-break/>end</text:p><text:p text:style-name="Break">Page <text:page-number style:num-format="I"/> / <text:page-number>7</text:page-number></text:p>');
  for (const [options, expected] of [
    ["UTF8,CRLF", encode("\uFEFFΩ1 literal 99\r\nend\r\nPage II / 2\r\n")],
    ["UNICODE", new Uint8Array(Buffer.from("\uFEFFΩ1 literal 99\nend\nPage II / 2\n", "utf16le"))]
  ] as const) {
    const files = new Map([["/input.odt", input.slice()]]);
    const result = await runSofficeCli(["--convert-to", `txt:Text (encoded):${options}`, "/input.odt"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.txt"), expected);
    assert.deepEqual(files.get("/input.odt"), input);
  }
});

it("uses the standard text layout for automatic page overflow inside one paragraph", async () => {
  const input = document(`<text:p>${Array.from({length: 90}, () => 'Page: <text:page-number>99</text:page-number> literal 99').join("<text:line-break/>")}</text:p>`);
  const files = new Map([["/input.odt", input]]);
  const control = await runSofficeCli(["--convert-to", "txt:Text:UTF8", "/input.odt"], files);
  assert.equal(control.exitCode, 0, control.stderr);
  const expected = files.get("/input.txt")!;
  assert.ok(new TextDecoder().decode(expected).includes("Page: 2 literal 99"));
  const result = await runSofficeCli(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/input.txt"), expected);
});

it("rejects synchronous page layout atomically with an asynchronous API diagnostic", () => {
  const input = new Uint8Array(Buffer.from(reference.cases[1]!.inputBase64, "base64")), previous = encode("previous TXT");
  const files = new Map([["/input.odt", input.slice()], ["/input.txt", previous]]);
  const result = runSofficeCliSync(args, files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("requires the asynchronous runSofficeCli API"));
  assert.deepEqual(files.get("/input.txt"), previous);
  assert.deepEqual(files.get("/input.odt"), input);
});

it("keeps literal page numbers available in synchronous encoded exports", () => {
  const sample = reference.cases[3]!, files = new Map([["/input.odt", new Uint8Array(Buffer.from(sample.inputBase64, "base64"))]]);
  const result = runSofficeCliSync(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/input.txt"), encode(sample.expected));
});

for (const mode of ["cancel", "input-limit", "output-limit"] as const) it(`keeps encoded page field output atomic on ${mode}`, async t => {
  const input = new Uint8Array(Buffer.from(reference.cases[1]!.inputBase64, "base64")), previous = encode("previous TXT");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error("cancel page layout");
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    if (mode === "cancel") controller.abort(failure);
    return write.call(this, position, bytes);
  });
  try {
    await writeFuseFile(fs, "/input.odt", input);
    await writeFuseFile(fs, "/input.txt", previous);
    await assert.rejects(runSofficeFileCli(args, {
      filesystem: fs, signal: controller.signal,
      limits: mode === "input-limit" ? {maxInputBytes: input.length - 1} : mode === "output-limit" ? {maxOutputBytes: 5} : {},
      stdout: {async write() {}}, stderr: {async write() {}}
    }));
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.txt"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.txt"]);
  } finally {await fs.destroy();}
});
