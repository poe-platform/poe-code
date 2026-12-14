import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, PdfFileSource, PdfMemoryBudget, cosArray, cosDict, cosName, cosStream, cosString, dictSet } from "@poe-code/pdf-ast";
import { bindFileOutputBudget } from "safe-bash-contracts/filesystem-output-budget";
import { createPdfinfoCommand, createPdffontsCommand, createPdfdetachCommand, inspectPdfBytes } from "./index.js";
import { sortedDestinations } from "./destinations.js";
import { sortMetadataIndices } from "./metadata-order.js";

function budget(maximum = 8 * 1024 * 1024) {
  let live = 0, peak = 0, reservations = 0;
  return {
    get live() { return live; }, get peak() { return peak; }, get reservations() { return reservations; },
    reserve(bytes: number) {
      if (bytes > maximum - live) throw new Error("shared working-memory limit");
      live += bytes; peak = Math.max(peak, live); reservations++;
      return () => { live -= bytes; assert.ok(live >= 0); };
    },
  };
}

const modes = [
  { create: createPdfinfoCommand, flags: [] },
  { create: createPdffontsCommand, flags: [] },
  { create: createPdfdetachCommand, flags: ["-list"] },
  { create: createPdfdetachCommand, flags: ["-save", "1", "-o", "out.bin"] },
];

async function fixture(mode = modes[0]!, stdin = false) {
  const doc = PdfDocument.create(); doc.addPage().drawText("Inspection", { x: 10, y: 10 });
  const attachment = new Uint8Array(4096).map((_, i) => i % 251);
  const stream = doc.cos.allocateObject(cosStream(cosDict({ Type: cosName("EmbeddedFile") }), attachment));
  const spec = doc.cos.allocateObject(cosDict({ Type: cosName("Filespec"), F: cosString("data.bin"), EF: cosDict({ F: stream }) }));
  dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "Names", cosDict({ EmbeddedFiles: cosDict({ Names: cosArray([cosString("data.bin"), spec]) }) }));
  const input = doc.save(), fs = createMemoryFuseFileSystem(), original = new TextEncoder().encode("KEEP");
  await mkdirFusePath(fs, "/scratch");
  await writeFuseFile(fs, "/in.pdf", input); await writeFuseFile(fs, "/out.bin", original);
  const command = mode.create(), controller = new AbortController();
  let stdout = "", stderr = "";
  const context = {
    command: command.name, args: [...mode.flags, stdin ? "-" : "in.pdf"], fs, cwd: "/", env: { TMPDIR: "/scratch" }, signal: controller.signal,
    registerCleanup() {},
    stdin: { async *[Symbol.asyncIterator]() { if (stdin) for (let at = 0; at < input.length; at += 37) yield input.subarray(at, at + 37); } },
    stdout: { async write(bytes: Uint8Array) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
  };
  return { command, context, fs, controller, original, attachment, get stdout() { return stdout; }, get stderr() { return stderr; } };
}

for (const mode of modes) for (const stdin of [false, true]) {
  it(`${mode.create().name} ${mode.flags.join(" ")} admits file/stdin=${stdin} work and preserves successful bytes`, async () => {
    const f = await fixture(mode, stdin);
    try {
      for (const maximum of [512, 128 * 1024]) {
        const memoryBudget = budget(maximum);
        await assert.rejects(async () => f.command.execute({ ...f.context, memoryBudget }), /working-memory/);
        assert.equal(memoryBudget.live, 0); assert.equal(f.stdout, "");
        assert.deepEqual(await readFuseFile(f.fs, "/out.bin"), f.original);
        assert.deepEqual(await readFuseDirectory(f.fs, "/scratch"), []);
      }
      const memoryBudget = budget();
      assert.equal((await f.command.execute({ ...f.context, memoryBudget })).exitCode, 0, f.stderr);
      assert.ok(memoryBudget.reservations > 0); assert.ok(memoryBudget.peak > 0); assert.equal(memoryBudget.live, 0);
      const stdout = f.stdout, output = await readFuseFile(f.fs, "/out.bin");
      if (mode.flags.includes("-save")) assert.deepEqual(output, f.attachment);
      if (mode.flags.includes("-list")) assert.equal(stdout, "1 embedded files\n1: data.bin\n");
      assert.equal((await f.command.execute(f.context)).exitCode, 0, f.stderr);
      assert.equal(f.stdout, stdout + stdout); assert.deepEqual(await readFuseFile(f.fs, "/out.bin"), output);
      assert.deepEqual(await readFuseDirectory(f.fs, "/scratch"), []);
      memoryBudget.reserve(8 * 1024 * 1024)(); assert.equal(memoryBudget.live, 0);
    } finally { await f.fs.destroy(); }
  });
}

it("rejects before backing reads when the first reservation is denied", async t => {
  const f = await fixture(), memoryBudget = budget(512);
  const read = t.mock.method(f.fs, "read");
  try {
    await assert.rejects(async () => f.command.execute({ ...f.context, memoryBudget }), /working-memory/);
    assert.equal(read.mock.callCount(), 0); assert.equal(memoryBudget.live, 0);
  } finally { await f.fs.destroy(); }
});

for (const mode of modes) it(`${mode.create().name} ${mode.flags.join(" ")} releases admission after cancellation`, async t => {
  const f = await fixture(mode), memoryBudget = budget(), failure = new Error("cancel PDF read"), read = f.fs.read;
  let triggered = false;
  t.mock.method(f.fs, "read", async (...args: Parameters<typeof read>) => {
    const bytes = await read.apply(f.fs, args);
    triggered = true; f.controller.abort(failure); return bytes;
  });
  try {
    await assert.rejects(async () => f.command.execute({ ...f.context, memoryBudget }), error => error === failure);
    assert.equal(triggered, true); assert.ok(memoryBudget.reservations > 0); assert.equal(memoryBudget.live, 0);
    assert.equal(f.stdout, ""); assert.deepEqual(await readFuseFile(f.fs, "/out.bin"), f.original);
    assert.deepEqual(await readFuseDirectory(f.fs, "/scratch"), []);
  } finally { await f.fs.destroy(); }
});

for (const mode of modes) it(`${mode.create().name} ${mode.flags.join(" ")} releases admission after output failure`, async () => {
  const f = await fixture(mode), memoryBudget = budget(), failure = new Error("output EIO");
  let writes = 0;
  const context = { ...f.context, memoryBudget, stdout: { async write() { writes++; throw failure; } } };
  bindFileOutputBudget(context, sink => ({ async write(bytes) {
    writes++; assert.ok(memoryBudget.live > 0); await sink.write(bytes); throw failure;
  } }));
  try {
    await assert.rejects(async () => f.command.execute(context), error => error === failure);
    assert.ok(writes > 0); assert.ok(memoryBudget.reservations > 0); assert.equal(memoryBudget.live, 0);
    assert.deepEqual(await readFuseFile(f.fs, "/out.bin"), f.original);
    assert.deepEqual(await readFuseDirectory(f.fs, "/scratch"), []);
  } finally { await f.fs.destroy(); }
});

it("admits metadata staging before creating its buffer and releases earlier input work", async t => {
  const f = await fixture(), memory = budget(), fromStream = PdfFileSource.fromStream;
  let staging = false, denied = false;
  t.mock.method(PdfFileSource, "fromStream", (...args: Parameters<typeof fromStream>) => {
    staging = true; return fromStream(...args);
  });
  const memoryBudget = { reserve(bytes: number) {
    if (staging) { denied = true; throw new Error("shared working-memory limit"); }
    return memory.reserve(bytes);
  } };
  try {
    await assert.rejects(async () => f.command.execute({ ...f.context, memoryBudget }), /working-memory/);
    assert.equal(denied, true); assert.ok(memory.reservations > 0); assert.equal(memory.live, 0); assert.equal(f.stdout, "");
    assert.deepEqual(await readFuseDirectory(f.fs, "/scratch"), []);
  } finally { await f.fs.destroy(); }
});

for (const kind of ["indices", "destinations"]) it(`shares admission with ${kind} sorting and releases it on early return`, async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  async function* indices() { for (let i = 130; i >= 0; i--) yield i; }
  async function* destinations() { for (let i = 130; i >= 0; i--) yield { name: String(i) }; }
  try {
    for (const maximum of [512, 8 * 1024 * 1024]) {
      const parent = budget(maximum), memoryBudget = new PdfMemoryBudget(undefined, parent), storage = { fs, directory: "/scratch", memoryBudget };
      const run = async () => {
        const values = kind === "indices" ? sortMetadataIndices(indices(), (a, b) => a - b, storage)
          : sortedDestinations(destinations(), storage, new AbortController().signal);
        for await (const value of values) { assert.equal(kind === "indices" ? value : (value as { name: string }).name, kind === "indices" ? 0 : "0"); break; }
      };
      try {
        if (maximum === 512) await assert.rejects(run(), /working-memory/);
        else { await run(); assert.ok(parent.reservations > 0); }
        assert.equal(parent.live, 0);
        assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
      } finally { memoryBudget.close(); }
    }
  } finally { await fs.destroy(); }
});

it("preserves the allowance already held by another command", async () => {
  const f = await fixture(), memoryBudget = budget(), release = memoryBudget.reserve(8 * 1024 * 1024 - 512);
  try {
    await assert.rejects(async () => f.command.execute({ ...f.context, memoryBudget }), /working-memory/);
    assert.equal(memoryBudget.live, 8 * 1024 * 1024 - 512);
    assert.equal(f.stdout, "");
  } finally { release(); await f.fs.destroy(); }
  assert.equal(memoryBudget.live, 0);
});

it("encodes large Unicode metadata in bounded chunks without changing bytes", async () => {
  const f = await fixture(), memoryBudget = budget(32 * 1024 * 1024), doc = PdfDocument.create(); doc.addPage();
  doc.setTitle("Résumé 😀".repeat(6000));
  const bytes = doc.save(), expected = inspectPdfBytes(bytes, ["in.pdf"]);
  await writeFuseFile(f.fs, "/in.pdf", bytes);
  const chunks: Buffer[] = [];
  try {
    const result = await f.command.execute({ ...f.context, memoryBudget, stdout: { async write(chunk: Uint8Array) {
      assert.ok(chunk.length <= 65536); chunks.push(Buffer.from(chunk));
    } } });
    assert.equal(result.exitCode, 0);
    assert.equal(Buffer.concat(chunks).toString(), expected.stdout);
    assert.equal(memoryBudget.live, 0);
  } finally { await f.fs.destroy(); }
});

it("preserves the seeded attachment when atomic publication fails", async () => {
  const f = await fixture(modes[3]), memoryBudget = budget();
  let triggered = false;
  const fs = new Proxy(f.fs, { get(target, key) {
    if (key === "publish") return async () => {
      triggered = true; throw Object.assign(new Error("publication EIO"), { code: "EIO" });
    };
    const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
  } });
  try {
    assert.equal((await f.command.execute({ ...f.context, fs, memoryBudget })).exitCode, 2);
    assert.equal(triggered, true); assert.ok(memoryBudget.reservations > 0); assert.equal(memoryBudget.live, 0);
    assert.deepEqual(await readFuseFile(f.fs, "/out.bin"), f.original);
    assert.deepEqual(await readFuseDirectory(f.fs, "/scratch"), []);
  } finally { await f.fs.destroy(); }
});
