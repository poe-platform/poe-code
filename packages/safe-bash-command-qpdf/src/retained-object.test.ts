import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument, PdfMemoryBudget, PdfRetainedDocument, cosArray, cosBool, cosDict, cosHexString, cosName, cosNull, cosNumber, cosRef, cosStream, cosString, dictGet, dictSet, serializeCosDocument } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { createQpdfCommand, runQpdfCli } from "./index.js";

for (const flag of [undefined, "--raw-stream-data", "--filtered-stream-data"]) it(`matches native stream inspection (${flag ?? "display"})`, async t => {
  const pages = t.mock.method(PdfRetainedDocument.prototype, "pages");
  const input = new Uint8Array(readFileSync(new URL("./fixtures/linearized.pdf", import.meta.url)));
  const document = PdfDocument.load(input);
  const stream = document.cos.getObject(2);
  assert.equal(stream?.kind, "stream");
  if (stream?.kind !== "stream") assert.fail("expected fixture stream");
  const expected = flag === "--raw-stream-data" ? stream.rawBytes : flag === "--filtered-stream-data" ? document.cos.decodeStream(stream) : new TextEncoder().encode("Object is stream.  Dictionary:\n<< /Filter /FlateDecode /Length 59 >>\n");
  const args = ["--show-object=2", ...(flag ? [flag] : []), "/in.pdf"];
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/in.pdf", input);
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [], carrier = createCommandArguments(args);
  const result = await createQpdfCommand().execute({ command: "qpdf", args: carrier.args, argumentValues: carrier, cwd: "/", env: {}, fs: fs, signal: new AbortController().signal,
    stdin: (async function* (): AsyncGenerator<Uint8Array> {})(), stdout: { async write(bytes: Uint8Array) { stdout.push(bytes.slice()); } }, stderr: { async write(bytes: Uint8Array) { stderr.push(bytes); } } });
  assert.equal(result.exitCode, 0);
  assert.deepEqual(new Uint8Array(Buffer.concat(stdout)), expected);
  assert.equal(Buffer.concat(stderr).toString(), "");
  if (flag) assert.equal(pages.mock.callCount(), 0, "selected stream inspection must not enumerate pages");
  const buffered = await runQpdfCli(args, new Map([["/in.pdf", input]]));
  assert.equal(buffered.exitCode, 0);
  assert.deepEqual(buffered.stdoutBytes ?? new TextEncoder().encode(buffered.stdout), expected);
  assert.equal(buffered.stderr, "");
});

for (const flag of ["--check", "--show-npages", "--show-pages", "--show-linearization"]) it(`retains page inspection when stream output is combined with ${flag}`, async t => {
  const input = new Uint8Array(readFileSync(new URL("./fixtures/linearized.pdf", import.meta.url)));
  const args = ["in.pdf", "--show-object=2", "--raw-stream-data", flag];
  const expected = await runQpdfCli(args, new Map([["in.pdf", input]]));
  const pages = t.mock.method(PdfRetainedDocument.prototype, "pages");
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/in.pdf", input);
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  try {
    const result = await createQpdfCommand().execute({ command: "qpdf", args, cwd: "/", env: {}, fs, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write(bytes) { stdout.push(bytes.slice()); } }, stderr: { async write(bytes) { stderr.push(bytes.slice()); } } });
    assert.equal(result.exitCode, expected.exitCode);
    assert.deepEqual(new Uint8Array(Buffer.concat(stdout)), expected.stdoutBytes ?? new TextEncoder().encode(expected.stdout));
    assert.equal(Buffer.concat(stderr).toString(), expected.stderr);
    assert.ok(pages.mock.callCount() > 0, "combined inspection still needs the page tree");
  } finally { await fs.destroy(); }
});

for (const mode of ["plain", "encrypted", "compressed", "missing", "invalid", "generation", "inline", "unicode", "wide"]) for (const flag of [undefined, "--raw-stream-data", "--filtered-stream-data"]) {
  it(`streams ${mode} object inspection (${flag ?? "display"}) with exact bytes`, async () => {
    const doc = PdfDocument.create(); doc.addPage();
    const bytes = Uint8Array.from({ length: 131072 }, (_, i) => i % 251);
    const value = mode === "compressed" ? cosArray([cosNull(), cosBool(true), cosNumber(-0.5), cosName("Odd Name"), cosRef(1), cosDict({ Empty: cosArray([]) })]) : cosStream(bytes);
    const ref = doc.cos.allocateObject(value); let number = ref.objectNumber;
    if (mode === "wide") doc.cos.objects.set(number, { objectNumber: number, generationNumber: 0, value: cosArray(Array.from({ length: 8192 }, (_, index) => cosNumber(index))) });
    if (mode === "unicode") {
      const text = "a".repeat(4095) + "😀end", utf16 = new Uint8Array(2 + text.length * 2); utf16.set([254, 255]); const view = new DataView(utf16.buffer); for (let i = 0; i < text.length; i++) view.setUint16(2 + i * 2, text.charCodeAt(i));
      doc.cos.objects.set(number, { objectNumber: number, generationNumber: 0, value: cosHexString(utf16) });
    }
    if (mode === "generation") doc.cos.objects.set(number, { ...doc.cos.objects.get(number)!, generationNumber: 7 });
    let input = doc.save(mode === "encrypted" ? { encrypt: { userPassword: "reader", ownerPassword: "owner" } } : mode === "compressed" ? { objectStreams: "generate" } : {});
    if (mode === "inline") {
      const root = doc.cos.resolveDict(dictGet(doc.cos.resolveDict(doc.cos.rootRef)!, "Pages"))!;
      dictSet(root, "Kids", cosArray([cosDict({ Type: cosName("Page"), MediaBox: cosArray([0, 0, 100, 200].map(value => cosNumber(value))) })]));
      input = serializeCosDocument({ objects: [...doc.cos.objects.values()], rootRef: doc.cos.rootRef, infoRef: doc.cos.infoRef });
      number = PdfDocument.load(input).getPage(0).ref.objectNumber;
    }
    if (mode === "missing") number = 999;
    if (mode === "invalid") number = NaN;
    const args = [`--show-object=${number},${mode === "generation" ? 7 : 0}`, ...(flag ? [flag] : []), ...(mode === "encrypted" ? ["--password=reader"] : []), "in.pdf"], expected = await runQpdfCli(args, new Map([["in.pdf", input]]));
    const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input);
    const guarded = new Proxy(fs, { get(_target, key) {
      if (key === "readFile" || key === "writeFile") return () => { throw new Error("Whole-file I/O forbidden"); };
      const value = Reflect.get(fs, key); return typeof value === "function" ? value.bind(fs) : value;
    } });
    const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [], carrier = createCommandArguments(args);
    const result = await createQpdfCommand().execute({ command: "qpdf", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: guarded, signal: new AbortController().signal,
      stdin: (async function* (): AsyncGenerator<Uint8Array> {})(), stdout: { async write(bytes: Uint8Array) { assert.ok(bytes.buffer.byteLength <= 65536); stdout.push(bytes.slice()); await Promise.resolve(); } }, stderr: { async write(bytes: Uint8Array) { stderr.push(bytes); } } });
    assert.equal(result.exitCode, expected.exitCode); assert.deepEqual(new Uint8Array(Buffer.concat(stdout)), expected.stdoutBytes ?? new TextEncoder().encode(expected.stdout)); assert.equal(Buffer.concat(stderr).toString(), expected.stderr); assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
  });
}

for (const mode of ["malformed", "memory"]) it(`validates the full object pass before publishing a selected stream: ${mode}`, async () => {
  const doc = PdfDocument.create(); doc.addPage();
  const selected = doc.cos.allocateObject(cosStream(new TextEncoder().encode("q\nQ\n")));
  doc.cos.allocateObject(cosString("unreferenced"));
  // Keep all xref offsets intact while making a later, unused object invalid.
  const original = Buffer.from(doc.save({ objectStreams: "disable" })).toString("latin1");
  assert.ok(original.includes("(unreferenced)"));
  const input = new Uint8Array(Buffer.from(original.replace("(unreferenced)", "]             "), "latin1"));
  const fs = createMemoryFuseFileSystem(), memoryBudget = new PdfMemoryBudget(mode === "memory" ? 2048 : 64 * 1024 * 1024);
  const keep = new TextEncoder().encode("KEEP");
  await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input); await writeFuseFile(fs, "/out.pdf", keep);
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  try {
    const run = async () => createQpdfCommand().execute({ command: "qpdf", args: ["in.pdf", `--show-object=${selected.objectNumber}`, "--raw-stream-data"],
      cwd: "/", env: { TMPDIR: "/scratch" }, fs, memoryBudget, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write(bytes) { stdout.push(bytes.slice()); } }, stderr: { async write(bytes) { stderr.push(bytes.slice()); } } });
    if (mode === "memory") {
      await assert.rejects(run, { code: "E_LIMIT" });
      assert.equal(Buffer.concat(stderr).toString(), "");
    } else {
      assert.equal((await run()).exitCode, 2);
      assert.equal(Buffer.concat(stderr).toString(), "qpdf: in.pdf: Unexpected PDF token: array-end\n");
    }
    assert.equal(Buffer.concat(stdout).length, 0);
    assert.equal(memoryBudget.liveBytes, 0);
    assert.deepEqual(await readFuseFile(fs, "/in.pdf"), input);
    assert.deepEqual(await readFuseFile(fs, "/out.pdf"), keep);
    assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
  } finally { await fs.destroy(); }
});

for (const mode of ["budget", "staging", "stdout", "cancel"]) it(`releases object-output backing after ${mode} failure`, async () => {
  const doc = PdfDocument.create(); doc.addPage(); const object = doc.cos.allocateObject(cosStream(new Uint8Array(131072).fill(65), { compress: true }));
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", doc.save());
  const reason = new Error("injected object-output failure"), controller = new AbortController(); let writes = 0;
  const guarded = new Proxy(fs, { get(_target, key) {
    if(key === "write" && mode === "staging")return async()=>{ throw reason; };
    const value = Reflect.get(fs, key); return typeof value === "function" ? value.bind(fs) : value;
  } });
  const carrier = createCommandArguments([`--show-object=${object.objectNumber}`, "--filtered-stream-data", "in.pdf"]);
  const context = { command: "qpdf", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: guarded, signal: controller.signal,
    stdin: (async function* (): AsyncGenerator<Uint8Array> {})(), stdout: { async write() { writes++; if (mode === "stdout") throw reason; if (mode === "cancel") controller.abort(reason); } }, stderr: { async write() {} } };
  await assert.rejects(async () => createQpdfCommand({ limits: mode === "budget" ? { maxOutputBytes: 1 } : {} }).execute(context), error => mode === "budget" ? error instanceof Error && error.message.toLowerCase().includes("limit") : error === reason);
  assert.equal(writes, mode === "budget" || mode === "staging" ? 0 : 1); assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
});
