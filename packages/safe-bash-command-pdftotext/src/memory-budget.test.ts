import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument, PdfRetainedPage, PdfRetainedDecodedImage } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import type { FuseFileSystem } from "@poe-code/safe-fs/contracts";
import { createCommandArguments } from "safe-bash-contracts";
import { FsError } from "safe-bash-contracts/errors";
import { createPdftotextCommand, createPdftohtmlCommand } from "./index.js";

function budget(maximum: number) {
  let live = 0, peak = 0, attempts = 0, admitted = 0;
  return {
    get live() { return live; }, get peak() { return peak; }, get attempts() { return attempts; }, get admitted() { return admitted; },
    reserve(bytes: number) {
      attempts++;
      if (bytes > maximum - live) throw new Error("shared working-memory limit");
      live += bytes; peak = Math.max(peak, live); admitted++;
      let released = false;
      return () => { if (!released) { live -= bytes; released = true; } };
    },
  };
}

async function fixture(html: boolean, flags: string[], stdin: boolean, stdout = false) {
  const doc = PdfDocument.create(), page = doc.addPage([32, 32]);
  page.drawText("hello", { x: 2, y: 20, size: 8 });
  page.drawImage(doc.embedRgbImage(2, 2, new Uint8Array(12).fill(80)), { x: 1, y: 1, width: 2, height: 2 });
  const input = doc.save(), fs = createMemoryFuseFileSystem();
  const destination = html ? flags.includes("-xml") ? "/out.xml" : "/out.html" : "/out.txt";
  const original = new TextEncoder().encode("KEEP THIS EXACT OUTPUT");
  await writeFuseFile(fs, "/in.pdf", input); await writeFuseFile(fs, destination, original);
  const args = createCommandArguments([...flags, ...(html && stdout ? ["-stdout"] : []), stdin ? "-" : "/in.pdf", !html && stdout ? "-" : destination]);
  const controller = new AbortController(); let output = "", stderr = "", handles = 0, reads = 0;
  const guarded = new Proxy(fs, { get(target, key) {
    if (key === "open") return async (...args: Parameters<FuseFileSystem["open"]>) => { const file = await target.open(...args); handles++; return file; };
    if (key === "createAnonymous") return async (...args: Parameters<NonNullable<FuseFileSystem["createAnonymous"]>>) => { const file = await target.createAnonymous!(...args); handles++; return file; };
    if (key === "release") return async (...args: Parameters<FuseFileSystem["release"]>) => { await target.release(...args); handles--; };
    if (key === "read") return async (...args: Parameters<FuseFileSystem["read"]>) => { reads++; return target.read(...args); };
    const value = Reflect.get(target, key); return typeof value === "function" ? value.bind(target) : value;
  } });
  const context = {
    command: html ? "pdftohtml" : "pdftotext", args: args.args, argumentValues: args, fs: guarded, cwd: "/", env: { TMPDIR: "/scratch" }, signal: controller.signal,
    stdin: { async *[Symbol.asyncIterator]() { if (stdin) for (let at = 0; at < input.length; at += 37) yield input.subarray(at, at + 37); } },
    stdout: { async write(bytes: Uint8Array) { output += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
  };
  return { fs, context, controller, destination, original, command: html ? createPdftohtmlCommand() : createPdftotextCommand(),
    get output() { return output; }, get stderr() { return stderr; }, get reads() { return reads; },
    async clean() { assert.equal(handles, 0); assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []); },
  };
}

const modes = [
  { html: false, flags: [] }, { html: false, flags: ["-raw", "-urls"] }, { html: false, flags: ["-raw", "-nopgbrk"] }, { html: false, flags: ["-layout"] },
  { html: false, flags: ["-bbox-layout"] }, { html: false, flags: ["-tsv"] }, { html: false, flags: ["-htmlmeta"] },
  { html: true, flags: ["-xml", "-i"] }, { html: true, flags: ["-noframes", "-i"] },
];
for (const { html, flags } of modes) for (const stdin of [false, true]) {
  test(`shared memory admission: ${html ? "html" : "text"} ${flags.join(" ")} stdin=${stdin}`, async () => {
    const f = await fixture(html, flags, stdin);
    try {
      for (const maximum of [512, 128 * 1024]) {
        const memoryBudget = budget(maximum);
        await assert.rejects(async () => f.command.execute({ ...f.context, memoryBudget }), /shared working-memory limit/);
        assert.ok(memoryBudget.attempts > 0); assert.equal(memoryBudget.live, 0);
        if (maximum === 512 && !stdin) assert.equal(f.reads, 0);
        assert.deepEqual(await readFuseFile(f.fs, f.destination), f.original); assert.equal(f.output, ""); await f.clean();
      }
      const maximum = flags.includes("-raw") ? 32 * 1024 * 1024 : 8 * 1024 * 1024;
      const memoryBudget = budget(maximum), releaseSibling = memoryBudget.reserve(37);
      assert.equal((await f.command.execute({ ...f.context, memoryBudget })).exitCode, 0);
      assert.ok(memoryBudget.admitted > 1); assert.ok(memoryBudget.peak > 37); assert.equal(memoryBudget.live, 37);
      releaseSibling(); memoryBudget.reserve(maximum)();
      const actual = await readFuseFile(f.fs, f.destination);
      if (flags.includes("-layout")) assert.equal(new TextDecoder().decode(actual), "hello\n\f");
      assert.equal((await f.command.execute(f.context)).exitCode, 0);
      assert.deepEqual(await readFuseFile(f.fs, f.destination), actual); assert.equal(f.stderr, ""); await f.clean();
    } finally { await f.fs.destroy(); }
  });
}

for (const html of [false, true]) for (const stdin of [false, true]) for (const failure of ["cancel", "publish", "stdout"]) {
  test(`shared memory cleanup: html=${html} stdin=${stdin} failure=${failure}`, async () => {
    const f = await fixture(html, html ? ["-xml", "-i"] : ["-layout"], stdin, failure === "stdout");
    const memoryBudget = budget(8 * 1024 * 1024), reason = new FsError("EIO", { path: f.destination });
    const base = f.context.fs; let injected = false;
    f.context.fs = new Proxy(base, { get(target, key) {
      if (failure === "cancel" && key === "read") return async (...args: Parameters<FuseFileSystem["read"]>) => {
        const bytes = await target.read(...args); injected = true; f.controller.abort(reason); return bytes;
      };
      if (failure === "publish" && key === "publish") return async (...args: Parameters<NonNullable<FuseFileSystem["publish"]>>) => {
        const input = args[2]; args[2] = (async function* () { for await (const bytes of input) { yield bytes; injected = true; throw reason; } })();
        return target.publish!(...args);
      };
      const value = Reflect.get(target, key); return typeof value === "function" ? value.bind(target) : value;
    } });
    if (failure === "stdout") f.context.stdout.write = async () => { injected = true; throw reason; };
    try {
      const execute = async () => f.command.execute({ ...f.context, memoryBudget });
      if (failure === "publish") assert.equal((await execute()).exitCode, html ? 0 : 2);
      else await assert.rejects(execute, error => error === reason);
      assert.equal(injected, true); assert.ok(memoryBudget.admitted > 0); assert.equal(memoryBudget.live, 0);
      assert.deepEqual(await readFuseFile(f.fs, f.destination), f.original); assert.equal(f.output, ""); await f.clean();
    } finally { await f.fs.destroy(); }
  });
}

for (const { html, flags } of [...modes, { html: false, flags: ["-raw", "-tsv"] }]) {
  test(`page resource admission precedes evaluation: html=${html} ${flags.join(" ")}`, async t => {
    const f = await fixture(html, flags, false), memoryBudget = budget(64 * 1024 * 1024);
    let injected = false;
    const original = PdfRetainedPage.prototype.evaluateSteps;
    t.mock.method(PdfRetainedPage.prototype, "evaluateSteps", async function* (this: PdfRetainedPage, ...args: Parameters<typeof original>) {
      const options = args[1];
      assert.equal(typeof options?.onAllocation, "function");
      injected = true; options!.onAllocation!(64 * 1024 * 1024);
      yield* original.apply(this, args);
    });
    try {
      await assert.rejects(async () => f.command.execute({ ...f.context, memoryBudget }), /shared working-memory limit/);
      assert.equal(injected, true); assert.equal(memoryBudget.live, 0);
      assert.deepEqual(await readFuseFile(f.fs, f.destination), f.original); await f.clean();
    } finally { await f.fs.destroy(); }
  });
}

for (const flags of [["-xml"], ["-xml", "-fmt", "jpg"], ["-s", "-noframes"], ["-s", "-noframes", "-fmt", "jpg"], ["-xml", "-dataurls"]]) {
  test(`HTML image memory and output parity: ${flags.join(" ")}`, async () => {
    const f = await fixture(true, flags, true), memoryBudget = budget(32 * 1024 * 1024);
    try {
      assert.equal((await f.command.execute({ ...f.context, memoryBudget })).exitCode, 0);
      assert.ok(memoryBudget.admitted > 0); assert.equal(memoryBudget.live, 0); await f.clean();
      const outputs = new Map<string, Uint8Array>();
      for (const entry of await readFuseDirectory(f.fs, "/")) if (entry.type === "file") {
        const name = new TextDecoder().decode(entry.name); outputs.set(name, await readFuseFile(f.fs, "/" + name));
      }
      assert.equal((await f.command.execute(f.context)).exitCode, 0);
      for (const [name, bytes] of outputs) assert.deepEqual(await readFuseFile(f.fs, "/" + name), bytes);
      assert.equal(f.stderr, ""); await f.clean();
    } finally { await f.fs.destroy(); }
  });
}

for (const phase of ["decoder", "encoder"]) {
  test(`HTML image ${phase} rejection preserves output and releases reservations`, async t => {
    const f = await fixture(true, ["-xml"], false), memory = budget(32 * 1024 * 1024);
    let injected = false;
    const original = PdfRetainedDecodedImage.open;
    if (phase === "decoder") t.mock.method(PdfRetainedDecodedImage, "open", async (...args: Parameters<typeof original>) => {
      assert.equal(typeof args[3]?.onAllocation, "function"); injected = true;
      args[3]!.onAllocation!(32 * 1024 * 1024); return original.apply(PdfRetainedDecodedImage, args);
    });
    const rows = t.mock.method(PdfRetainedDecodedImage.prototype, "rows");
    const memoryBudget = { reserve(bytes: number) {
      if (phase === "encoder" && bytes === 1048576 + 65536 * 2 + 256) { injected = true; throw new Error("shared working-memory limit"); }
      return memory.reserve(bytes);
    } };
    try {
      await assert.rejects(async () => f.command.execute({ ...f.context, memoryBudget }), /shared working-memory limit/);
      assert.equal(injected, true); assert.equal(memory.live, 0); assert.equal(rows.mock.callCount(), phase === "encoder" ? 1 : 0);
      assert.deepEqual(await readFuseFile(f.fs, f.destination), f.original); await f.clean();
    } finally { await f.fs.destroy(); }
  });
}

for (const html of [false, true]) {
  test(`quota rejection during publication propagates: html=${html}`, async () => {
    const f = await fixture(html, html ? ["-xml", "-i"] : ["-layout"], false), memory = budget(8 * 1024 * 1024);
    let publishing = false, rejected = false;
    const base = f.context.fs;
    f.context.fs = new Proxy(base, { get(target, key) {
      if (key === "publish") return async (...args: Parameters<NonNullable<FuseFileSystem["publish"]>>) => {
        publishing = true; return target.publish!(...args);
      };
      const value = Reflect.get(target, key); return typeof value === "function" ? value.bind(target) : value;
    } });
    const memoryBudget = { reserve(bytes: number) {
      if (publishing) { rejected = true; throw new Error("shared working-memory limit"); }
      return memory.reserve(bytes);
    } };
    try {
      await assert.rejects(async () => f.command.execute({ ...f.context, memoryBudget }), /shared working-memory limit/);
      assert.equal(rejected, true); assert.equal(memory.live, 0);
      assert.deepEqual(await readFuseFile(f.fs, f.destination), f.original); await f.clean();
    } finally { await f.fs.destroy(); }
  });
}
