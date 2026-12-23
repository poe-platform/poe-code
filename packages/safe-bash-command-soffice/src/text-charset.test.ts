import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCliSync } from "./index.js";

const oracle = JSON.parse(readFileSync(new URL("./fixtures/text-charset/wasm.json", import.meta.url), "utf8")) as {
  cases: { input: string; sha256: string; outputs: Record<string, string> }[];
};
const encode = (text: string) => new TextEncoder().encode(text);

async function convert(input: Uint8Array, filename: string, filter: string, route: "command" | "sync" = "command") {
  const source = `/${filename}`, destination = `/output/${filename.slice(0, filename.lastIndexOf("."))}.txt`;
  const original = input.slice(), args = ["--convert-to", filter, "--outdir", "/output", source];
  if (route === "sync") {
    const files = new Map([[source, input]]), result = runSofficeCliSync(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get(source), original);
    return files.get(destination)!;
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, source, input);
    let stderr = "";
    const result = await createSofficeCommand().execute({ command: "soffice", fs, cwd: "/", env: {},
      ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(fs, source), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), [filename, "output"].sort());
    return await readFuseFile(fs, destination);
  } finally { await fs.destroy(); }
}

for (const sample of oracle.cases) {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/text-charset/${sample.input}`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.sha256);
  for (const [charset, hex] of Object.entries(sample.outputs)) {
    it(`matches recorded Writer Text ${charset} bytes for ${sample.input}`, async () => {
      assert.deepEqual(await convert(input, sample.input, `txt:Text:${charset}`), new Uint8Array(Buffer.from(hex, "hex")));
    });
    if (sample.input.endsWith(".docx")) {
      it(`preserves the encoded Text ${charset} control`, async () => {
        assert.deepEqual(await convert(input, sample.input, `txt:Text (encoded):${charset}`), new Uint8Array(Buffer.from(hex, "hex")));
      });
      it(`applies Writer Text ${charset} through the synchronous SDK`, async () => {
        assert.deepEqual(await convert(input, sample.input, `txt:Text:${charset}`, "sync"), new Uint8Array(Buffer.from(hex, "hex")));
      });
    }
  }
  for (const filter of ["txt", "txt:Text"]) it(`preserves default UTF8 content for ${sample.input} (${filter})`, async () => {
    assert.deepEqual(await convert(input, sample.input, filter), new Uint8Array(Buffer.from(sample.outputs.UTF8!, "hex")));
  });
}

it("selects ISO_8859_1 for representable Writer text", async () => {
  // Punctuation substitutions outside Latin-1 are a separate conversion concern.
  const input = createStoredZipArchive({ "word/document.xml": encode("<w:p><w:t>Café £</w:t></w:p>") });
  assert.deepEqual(await convert(input, "latin.docx", "txt:Text:ISO_8859_1"), Uint8Array.of(67, 97, 102, 233, 32, 163, 10));
});

it("preserves Unicode characters across bounded retained Text encoding chunks", async t => {
  const read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "read", async function(this: PagedStorage, position: number, length: number) {
    assert.ok(length <= 16384, "bounded reads");
    return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384, "bounded writes");
    return write.call(this, position, bytes);
  });
  const text = "a".repeat(16380) + "é€😀" + "b".repeat(16380) + "😀é";
  const input = createStoredZipArchive({ "word/document.xml": encode(`<w:p><w:t>${text}</w:t></w:p>`) });
  assert.deepEqual(await convert(input, "unicode.docx", "txt:Text:UNICODE"), new Uint8Array(Buffer.from(`\uFEFF${text}\n`, "utf16le")));
});

for (const failure of ["cancellation", "output limit", "storage"] as const) it(`keeps Text output atomic on ${failure}`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error(failure);
  const input = createStoredZipArchive({ "word/document.xml": encode("<w:p><w:t>Café</w:t></w:p>") }), previous = encode("existing output");
  const append = PagedStorage.prototype.append;
  let encoded = false;
  t.mock.method(PagedStorage.prototype, "append", async function(this: PagedStorage, bytes: Uint8Array) {
    if (bytes[0] === 255 && bytes[1] === 254) {
      encoded = true;
      if (failure === "cancellation") controller.abort(reason);
      if (failure === "storage") throw reason;
    }
    return append.call(this, bytes);
  });
  try {
    await writeFuseFile(fs, "/input.docx", input);
    await writeFuseFile(fs, "/input.txt", previous);
    const operation = createSofficeCommand(failure === "output limit" ? { limits: { maxOutputBytes: 1 } } : {}).execute({
      command: "soffice", fs, cwd: "/", env: {}, signal: controller.signal,
      ...createCommandArguments(["--convert-to", "txt:Text:UNICODE", "/input.docx"]), stdin: toByteSource(""),
      stdout: { async write() {} }, stderr: { async write() {} }
    });
    await assert.rejects(async () => operation, failure === "output limit" ? /Output byte limit exceeded/ : (error: unknown) => error === reason);
    assert.ok(encoded, "reached charset conversion");
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.txt"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.txt"]);
  } finally { await fs.destroy(); }
});
