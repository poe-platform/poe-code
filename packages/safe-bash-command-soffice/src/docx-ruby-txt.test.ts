import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createQuotaFuseFileSystem } from "@poe-code/safe-fs/fs/quota";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import reference from "./fixtures/docx-ruby-txt/reference.json" with { type: "json" };

const encoder = new TextEncoder();
const fixture = async (name: string) => new Uint8Array(await readFile(new URL(`./fixtures/docx-ruby-txt/${name}.docx`, import.meta.url)));
const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const ruby = (annotation: string, base: string) => `<w:r><w:ruby><w:rt>${annotation}</w:rt><w:rubyBase>${base}</w:rubyBase></w:ruby></w:r>`;
const document = (body: string) => createStoredZipArchive({"word/document.xml": encoder.encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`)});

async function convert(input: Uint8Array, route: "command" | "file" | "bytes" | "sync" = "command") {
  const original = input.slice(), args = ["--headless", "--convert-to", "txt", "--outdir", "/output", "/input.docx"];
  if (route === "bytes" || route === "sync") {
    const files = new Map([["/input.docx", input]]);
    const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    return files.get("/output/input.txt");
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) { assert.fail(new TextDecoder().decode(bytes)); }}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks}) :
      await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "output"]);
    return await readFuseFile(fs, "/output/input.txt");
  } finally { await fs.destroy(); }
}

for (const route of ["command", "sync"] as const)
for (const {name, inputSha256, outputSha256, expected} of reference.cases) it(`matches recorded DOCX ruby TXT: ${name} (${route})`, async () => {
  const input = await fixture(name), output = encoder.encode(expected);
  assert.equal(createHash("sha256").update(input).digest("hex"), inputSha256);
  assert.equal(createHash("sha256").update(output).digest("hex"), outputSha256);
  assert.deepEqual(await convert(input, route), output);
});

for (const route of ["file", "bytes"] as const) it(`omits paired DOCX ruby annotations through ${route}`, async () => {
  assert.deepEqual(await convert(await fixture("pair"), route), encoder.encode(reference.cases.find(value => value.name === "pair")!.expected));
});

for (const route of ["command", "sync"] as const) it(`preserves split base spans, literal hints and spacing (${route})`, async () => {
  for (const annotation of [run("hint"), run("read"), run("hint".repeat(5000)) + "<w:r><w:tab/><w:br/></w:r>"]) {
    const body = `<w:p>${run("Before ")}${ruby(annotation, run("Ba") + run("se "))}${run("between ")}${ruby(run("note"), run("Other"))}${run(" after Basehint hint")}</w:p>`;
    assert.deepEqual(await convert(document(body), route), encoder.encode("\uFEFFBefore Base between Other after Basehint hint\n"));
  }
  assert.deepEqual(await convert(document(`<w:p>${ruby("", run("Base"))}${run(" after")}</w:p>`), route), encoder.encode("\uFEFFBase after\n"));
});

for (const route of ["command", "sync"] as const) it(`keeps ruby base text inside table cells (${route})`, async () => {
  const body = `<w:tbl><w:tr><w:tc><w:p>${run("Before ")}${ruby(run("hint"), run("Base"))}${run(" after")}</w:p></w:tc></w:tr></w:tbl>`;
  assert.deepEqual(await convert(document(body), route), encoder.encode("\uFEFFBefore Base after\n"));
});

for (const failure of ["none", "storage", "cancel publication", "output limit"] as const)
it(`DOCX ruby TXT retains bounded storage and atomic output: ${failure}`, async t => {
  const fs = createQuotaFuseFileSystem(createMemoryFuseFileSystem(), {maxBytes: 16 * 1024 * 1024}), controller = new AbortController();
  const input = await fixture("pair"), previous = encoder.encode("existing TXT");
  const read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  let reads = 0, writes = 0, published = 0;
  t.mock.method(PagedStorage.prototype, "read", async function (this: PagedStorage, position: number, length: number) {
    assert.ok(length <= 16384); reads++;
    return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    if (++writes === 8 && failure === "storage") throw new Error("ruby storage failed");
    return write.call(this, position, bytes);
  });
  const publish = fs.publish!.bind(fs);
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.txt", previous);
    fs.publish = async (parent, name, chunks, options) => publish(parent, name, (async function* () {
      for await (const bytes of chunks) {
        assert.ok(bytes.length <= 16384); published++;
        if (failure === "cancel publication") controller.abort();
        yield bytes;
      }
    })(), options);
    let stderr = "";
    const operation = runSofficeFileCli(["--convert-to", "txt", "/input.docx"], {
      filesystem: fs, signal: controller.signal, limits: failure === "output limit" ? {maxOutputBytes: 10} : {},
      stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    if (failure === "none") {
      assert.equal((await operation).exitCode, 0, stderr);
      assert.ok(reads > 0 && writes > 0 && published > 0);
      assert.deepEqual(await readFuseFile(fs, "/input.txt"), encoder.encode("\uFEFFBefore Base between Other after\n"));
    } else {
      if (failure === "storage") {
        assert.equal((await operation).exitCode, 1);
        assert.ok(stderr.includes("ruby storage failed"));
      } else await assert.rejects(operation, failure === "cancel publication" ? {name: "AbortError"} : /Output byte limit exceeded/);
      if (failure === "cancel publication") assert.ok(published > 0);
      assert.deepEqual(await readFuseFile(fs, "/input.txt"), previous);
    }
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.txt"]);
  } finally { await fs.destroy(); }
});
