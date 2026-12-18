import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { PdfDocument, PdfError, PdfRetainedPage } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import type { FuseFileHandle, FuseFileSystem } from "@poe-code/safe-fs/contracts";
import { openFuseFile, mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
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
  const reservations = new Set<{ bytes: number }>();
  const context = {
    memoryBudget: { reserve(bytes: number) {
      const reservation = { bytes }; reservations.add(reservation);
      return () => { reservations.delete(reservation); };
    } },
    command: "pdftotext", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: guarded,
    signal: controller.signal, stdin: (async function* () {})(),
    stdout: { async write(bytes: Uint8Array) { chunks.push(bytes); } },
    stderr: { async write(bytes: Uint8Array) { errors.push(bytes.slice()); } },
  };
  return { fs, sentinel, pages, chunks, errors, controller, context, reservations, async clean() {
    assert.equal(reservations.size, 0, "all working memory is released before settling");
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

for (const encoding of ["UTF-8", "UTF-16"]) for (const eol of ["unix", "dos", "mac"]) {
  test(`stdout batches tiny fragments at encoded line and page boundaries: ${encoding} ${eol}`, async t => {
    const f = await fixture(t, ["-raw", "-enc", encoding, "-eol", eol]);
    // These code points contain 0A/0C/0D in either UTF-16 byte, but are not separators.
    const line = "ċĊč਀ఀഀ café ".repeat(20), tail = "tail";
    let fragments = 0;
    t.mock.method(PdfRetainedPage.prototype, "streamRawText", async function* () {
      const reused = new Uint8Array(1);
      for (const byte of new TextEncoder().encode(line + "\n" + tail)) {
        reused[0] = byte; fragments++; yield reused;
      }
    });
    let writes = 0, offset = 0n;
    const file = await openFuseFile(f.fs, "/output.txt", { flag: "w" });
    f.context.stdout.write = async bytes => {
      writes++;
      offset += BigInt(await f.fs.write!(file.ino, file.fh, offset, bytes));
    };
    try {
      assert.equal((await createPdftotextCommand().execute(f.context)).exitCode, 0);
    } finally { await file.release(); }
    const ending = eol === "unix" ? "\n" : eol === "dos" ? "\r\n" : "\r";
    const expected = (line + ending + tail + "\f").repeat(2);
    const bytes = await readFuseFile(f.fs, "/output.txt");
    assert.equal(new TextDecoder(encoding === "UTF-16" ? "utf-16be" : "utf-8").decode(bytes), expected);
    assert.equal(writes, 4);
    assert.ok(fragments > writes * 100);
    await f.clean();
  });
}

for (const encoding of ["UTF-8", "UTF-16"]) test(`stdout bounds a long unterminated line and waits before consuming more fragments: ${encoding}`, async t => {
  const f = await fixture(t, ["-raw", "-nopgbrk", "-l", "1", "-enc", encoding]);
  const text = "abcdefghijklm".repeat(4000);
  let resumed = false;
  t.mock.method(PdfRetainedPage.prototype, "streamRawText", async function* () {
    yield new TextEncoder().encode(text);
    resumed = true;
    yield new TextEncoder().encode("tail");
  });
  f.context.stdout.write = async bytes => {
    assert.ok(bytes.length <= 16 * 1024);
    if (f.chunks.length === 0) {
      await new Promise<void>(resolve => setImmediate(resolve));
      assert.equal(resumed, false);
    }
    f.chunks.push(bytes);
  };
  assert.equal((await createPdftotextCommand().execute(f.context)).exitCode, 0);
  assert.equal(new TextDecoder(encoding === "UTF-16" ? "utf-16be" : "utf-8").decode(Buffer.concat(f.chunks)), text + "tail");
  const length = (text.length + 4) * (encoding === "UTF-16" ? 2 : 1);
  assert.deepEqual(f.chunks.map(chunk => chunk.length), [...Array(Math.floor(length / 16384)).fill(16384), length % 16384]);
  await f.clean();
});

test("stdout preserves a buffered partial line before an extraction error", async t => {
  const f = await fixture(t, ["-raw"]);
  t.mock.method(PdfRetainedPage.prototype, "streamRawText", async function* () {
    yield new TextEncoder().encode("first line\npartial");
    yield new TextEncoder().encode(" prefix");
    throw new PdfError("E_PARSE", "broken mid-line");
  });
  assert.equal((await createPdftotextCommand().execute(f.context)).exitCode, 1);
  assert.equal(Buffer.concat(f.chunks).toString(), "first line\npartial prefix");
  assert.equal(f.chunks.length, 2);
  assert.ok(Buffer.concat(f.errors).toString().includes("broken mid-line"));
  await f.clean();
});

for (const failure of ["output limit", "sink failure"]) test(`stdout preserves accepted batches without retrying a ${failure}`, async t => {
  const f = await fixture(t, ["-raw"]), reason = new Error(failure);
  let produced = 0, closed = false, writes = 0;
  t.mock.method(PdfRetainedPage.prototype, "streamRawText", async function* () {
    try {
      for (const text of ["first", " line", "\n", "second", " line", "\n", "unreachable"]) {
        produced++; yield new TextEncoder().encode(text);
      }
    } finally { closed = true; }
  });
  f.context.stdout.write = async bytes => {
    writes++;
    if (failure === "output limit" ? Buffer.concat(f.chunks).length + bytes.length > 11 : writes === 2) throw reason;
    f.chunks.push(bytes);
  };
  await assert.rejects(async () => createPdftotextCommand().execute(f.context), error => error === reason);
  assert.equal(Buffer.concat(f.chunks).toString(), "first line\n");
  assert.equal(writes, 2);
  assert.equal(produced, 6);
  assert.equal(closed, true);
  await f.clean();
});

for (const failure of ["none", "admission", "sink", "abort"]) test(`stdout admits only each owned chunk and releases it on ${failure}`, async t => {
  const f = await fixture(t, ["-raw", "-nopgbrk", "-l", "1"]), reason = new Error(failure);
  const first = "first line\n", second = "second line\n";
  let closed = false, writes = 0, admitted = 0, streaming = false;
  t.mock.method(PdfRetainedPage.prototype, "streamRawText", async function* () {
    try {
      streaming = true;
      yield new TextEncoder().encode(first);
      assert.ok([...f.reservations].every(entry => entry.bytes !== first.length), "completed write releases its copy");
      yield new TextEncoder().encode(second);
      assert.ok([...f.reservations].every(entry => entry.bytes !== second.length));
    } finally { closed = true; }
  });
  const reserve = f.context.memoryBudget.reserve;
  f.context.memoryBudget.reserve = bytes => {
    if (streaming && (bytes === first.length || bytes === second.length)) {
      admitted++;
      if (failure === "admission" && admitted === 2) throw reason;
    }
    return reserve(bytes);
  };
  f.context.stdout.write = async bytes => {
    writes++;
    assert.equal(bytes.buffer.byteLength, bytes.length, "short lines do not retain the staging array");
    assert.equal([...f.reservations].filter(entry => entry.bytes === bytes.length).length, 1, "copy is admitted during the write");
    if (writes === 2) {
      if (failure === "sink") throw reason;
      if (failure === "abort") { f.controller.abort(reason); return; }
    }
    f.chunks.push(bytes);
  };
  const work = createPdftotextCommand().execute(f.context);
  if (failure === "none") assert.equal((await work).exitCode, 0);
  else await assert.rejects(async () => work, error => error === reason);
  assert.equal(admitted, 2);
  assert.equal(writes, failure === "admission" ? 1 : 2);
  assert.equal(Buffer.concat(f.chunks).toString(), first + (failure === "none" ? second : ""));
  assert.equal(closed, true);
  await f.clean();
});
