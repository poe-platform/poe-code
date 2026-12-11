import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { PdfDocument, PdfError, PdfRetainedPage } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import type { FuseFileHandle, FuseFileSystem } from "@poe-code/safe-fs/contracts";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts";
import { createBytePipe } from "safe-bash-contracts/io";
import { createPdftotextCommand, pdftotext } from "./index.js";

async function fixture(t: TestContext, flags: string[], output = "-", tailFailure?: Error) {
  const document = PdfDocument.create();
  for (let page = 0; page < 2; page++) document.addPage().drawText(`page ${page + 1}: café`, { x: 20, y: 100, size: 12 });
  const input = document.save(), sentinel = new TextEncoder().encode("keep existing output");
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.pdf", input);
  await writeFuseFile(fs, "/output.txt", sentinel);
  await mkdirFusePath(fs, "/scratch");
  await writeFuseFile(fs, "/scratch/unrelated", sentinel);
  const handles = new Set<FuseFileHandle>();
  const guarded = new Proxy(fs, { get(target, key) {
    if (key === "open") return async (...args: Parameters<FuseFileSystem["open"]>) => {
      const handle = await target.open(...args); handles.add(handle); return handle;
    };
    if (key === "createAnonymous") return async (...args: Parameters<NonNullable<FuseFileSystem["createAnonymous"]>>) => {
      const entry = await target.createAnonymous!(...args); handles.add(entry.fh); return entry;
    };
    if (key === "release") return async (...args: Parameters<FuseFileSystem["release"]>) => {
      await target.release(...args); handles.delete(args[1]);
    };
    const value = Reflect.get(target, key); return typeof value === "function" ? value.bind(target) : value;
  } });
  const pages: number[] = [], evaluate = PdfRetainedPage.prototype.evaluateSteps;
  t.mock.method(PdfRetainedPage.prototype, "evaluateSteps", async function* (this: PdfRetainedPage, ...args: Parameters<typeof evaluate>) {
    pages.push(this.index);
    if (tailFailure && this.index === 1) throw tailFailure;
    yield* evaluate.apply(this, args);
  });
  const carrier = createCommandArguments([...flags, "/input.pdf", output]), controller = new AbortController();
  const chunks: Uint8Array[] = [], errors: Uint8Array[] = [];
  const context = {
    command: "pdftotext", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: guarded,
    signal: controller.signal, stdin: (async function* () {})(),
    stdout: { async write(bytes: Uint8Array) { chunks.push(bytes.slice()); } },
    stderr: { async write(bytes: Uint8Array) { errors.push(bytes.slice()); } },
  };
  return { fs, sentinel, pages, chunks, errors, controller, context, async clean() {
    assert.equal(handles.size, 0, "all retained handles are released before settling");
    assert.deepEqual((await readFuseDirectory(fs, "/scratch")).map(entry => new TextDecoder().decode(entry.name)), ["unrelated"]);
    assert.deepEqual(await readFuseFile(fs, "/scratch/unrelated"), sentinel);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), input);
  } };
}

const modes = [[], ["-raw"], ["-layout"], ["-bbox"], ["-bbox-layout"], ["-tsv"], ["-raw", "-tsv"], ["-htmlmeta"], ["-urls"]];
for (const flags of modes) test(`stdout waits for its consumer before extracting later pages: ${flags}`, async t => {
  const f = await fixture(t, flags);
  let enter!: () => void, reject!: (reason: Error) => void;
  const entered = new Promise<void>(resolve => { enter = resolve; });
  const pending = new Promise<void>((_resolve, fail) => { reject = fail; });
  const reason = new Error("consumer closed");
  let writes = 0;
  f.context.stdout.write = async () => { writes++; enter(); await pending; };
  const work = createPdftotextCommand().execute(f.context);
  const rejected = assert.rejects(async () => await work, error => error === reason);
  await entered;
  try {
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.ok(f.pages.every(page => page === 0), `decoded pages before first write settled: ${f.pages}`);
    assert.equal(writes, 1);
  } finally { reject(reason); await rejected; await f.clean(); }
  assert.ok(f.pages.every(page => page === 0));
});

for (const execute of [createPdftotextCommand().execute, pdftotext]) for (const flags of [["-layout"], ["-layout", "-nopgbrk"]]) test(`closing a bounded stdout pipe stops extraction and releases retained storage: ${execute.name} ${flags}`, async t => {
  const f = await fixture(t, flags), pipe = createBytePipe({ highWaterMark: 1 });
  const work = execute({ ...f.context, stdout: pipe.writable });
  const rejected = assert.rejects(async () => await work, { code: "EPIPE" });
  const decoder = new TextDecoder();
  let line = "";
  for await (const chunk of pipe.readable) {
    line += decoder.decode(chunk, { stream: true });
    if (line.includes("\n")) break;
  }
  await rejected;
  assert.equal(line, "page 1: café\n");
  assert.deepEqual(f.pages, [0]);
  await f.clean();
});

test("cancelling a stalled stdout write stops extraction and releases retained storage", async t => {
  const f = await fixture(t, ["-layout"]), reason = new Error("cancel stdout");
  let enter!: () => void;
  const entered = new Promise<void>(resolve => { enter = resolve; });
  f.context.stdout.write = async () => { enter(); await new Promise<void>(() => {}); };
  const work = createPdftotextCommand().execute(f.context);
  const rejected = assert.rejects(async () => await work, error => error === reason);
  await entered;
  f.controller.abort(reason);
  await rejected;
  assert.deepEqual(f.pages, [0]);
  await f.clean();
});

for (const output of ["-", "/output.txt"]) test(`late extraction errors preserve diagnostics and atomic files: ${output}`, async t => {
  const f = await fixture(t, ["-layout"], output, new PdfError("E_PARSE", "broken later page"));
  assert.equal((await createPdftotextCommand().execute(f.context)).exitCode, 1);
  assert.ok(Buffer.concat(f.errors).toString().includes("broken later page"));
  assert.equal(Buffer.concat(f.chunks).toString(), output === "-" ? "page 1: café\n\f" : "");
  assert.deepEqual(await readFuseFile(f.fs, "/output.txt"), f.sentinel);
  assert.deepEqual(f.pages, [0, 1]);
  await f.clean();
});

for (const flags of modes) test(`streaming preserves named output bytes: ${flags}`, async t => {
  const f = await fixture(t, [...flags, "-enc", "UTF-16", "-eol", "dos"]);
  assert.equal((await createPdftotextCommand().execute(f.context)).exitCode, 0);
  const carrier = createCommandArguments([...flags, "-enc", "UTF-16", "-eol", "dos", "/input.pdf", "/output.txt"]);
  assert.equal((await createPdftotextCommand().execute({ ...f.context, args: carrier.args, argumentValues: carrier })).exitCode, 0);
  assert.deepEqual(Buffer.concat(f.chunks), Buffer.from(await readFuseFile(f.fs, "/output.txt")));
  await f.clean();
});

for (const execute of [createPdftotextCommand().execute, pdftotext]) test(`named output succeeds with a closed stdout consumer: ${execute.name}`, async t => {
  const f = await fixture(t, ["-layout"], "/output.txt"), pipe = createBytePipe();
  await pipe.readable[Symbol.asyncIterator]().return?.();
  assert.equal((await execute({ ...f.context, stdout: pipe.writable })).exitCode, 0);
  assert.deepEqual(f.pages, [0, 1]);
  assert.equal(new TextDecoder().decode(await readFuseFile(f.fs, "/output.txt")), "page 1: café\n\fpage 2: café\n\f");
  await f.clean();
});
