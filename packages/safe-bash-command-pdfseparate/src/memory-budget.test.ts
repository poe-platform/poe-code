import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, PdfFileSource, PdfStagedOutputs, dictDelete, dictGet, dictSet } from "@poe-code/pdf-ast";
import { bindFileOutputBudget } from "safe-bash-contracts/filesystem-output-budget";
import { createPdfseparateCommand } from "./index.js";

function budget(maximum = 64 * 1024 * 1024) {
  let live = 0, reservations = 0;
  return {
    get live() { return live; }, get reservations() { return reservations; },
    reserve(bytes: number) {
      if (bytes > maximum - live) throw new Error("shared working-memory limit");
      live += bytes; reservations++;
      return () => { live -= bytes; assert.ok(live >= 0); };
    },
  };
}

async function fixture(encrypted = false) {
  const doc = PdfDocument.create(), samples = Uint8Array.from({ length: 18 }, (_, i) => i * 13);
  const image = doc.embedRgbImage(2, 3, samples);
  for (let i = 1; i <= 2; i++) {
    const page = doc.addPage([100 + i, 200]);
    page.drawText(`Page ${i}`, { x: 10, y: 20, font: "Helvetica" });
    page.drawImage(image, { x: 10, y: 40, width: 20, height: 30 });
  }
  const first = doc.getPage(0).pageDict, parent = doc.cos.resolveDict(dictGet(first, "Parent")!)!;
  dictSet(parent, "MediaBox", dictGet(first, "MediaBox")!);
  dictDelete(first, "MediaBox");
  const input = doc.save(encrypted ? { encrypt: { revision: 3, ownerPassword: "owner" } } : {});
  const fs = createMemoryFuseFileSystem(), original = new TextEncoder().encode("KEEP"), controller = new AbortController();
  await mkdirFusePath(fs, "/scratch");
  await writeFuseFile(fs, "/in.pdf", input);
  for (let i = 1; i <= 2; i++) await writeFuseFile(fs, `/out-0${i}.pdf`, original);
  const context = {
    command: "pdfseparate", args: ["in.pdf", "out-%02d.pdf"], cwd: "/", env: { TMPDIR: "/scratch" }, fs, signal: controller.signal,
    registerCleanup() {},
    stdin: (async function* (): AsyncGenerator<Uint8Array> {})(), stdout: { async write() {} }, stderr: { async write() {} },
  };
  return { fs, context, controller, input, samples, async clean(preserved = true) {
    assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
    assert.deepEqual(await readFuseFile(fs, "/in.pdf"), input);
    if (preserved) for (let i = 1; i <= 2; i++) assert.deepEqual(await readFuseFile(fs, `/out-0${i}.pdf`), original);
  } };
}

for (const maximum of [0, 512, 128 * 1024]) it(`refuses ${maximum} bytes of caller memory without replacing outputs`, async t => {
  const f = await fixture(), memoryBudget = budget(maximum), read = t.mock.method(f.fs, "read");
  try {
    await assert.rejects(async () => createPdfseparateCommand().execute({ ...f.context, memoryBudget }), /working-memory/);
    if (maximum === 0) assert.equal(read.mock.callCount(), 0);
    assert.equal(memoryBudget.live, 0);
    await f.clean();
  } finally { await f.fs.destroy(); }
});

for (const encrypted of [false, true]) it(`preserves page content and releases successful admission (encrypted=${encrypted})`, async () => {
  const f = await fixture(encrypted), memoryBudget = budget();
  try {
    assert.equal((await createPdfseparateCommand().execute({ ...f.context, memoryBudget })).exitCode, 0);
    assert.ok(memoryBudget.reservations > 0); assert.equal(memoryBudget.live, 0);
    for (let i = 1; i <= 2; i++) {
      const output = PdfDocument.load(await readFuseFile(f.fs, `/out-0${i}.pdf`));
      assert.equal(output.pageCount, 1); assert.equal(Boolean(output.cos.encryption), encrypted);
      assert.ok(output.extractText().includes(`Page ${i}`));
      const page = output.getPage(0), resources = page.getResourcesDict();
      assert.deepEqual(page.getSize(), { width: 100 + i, height: 200 });
      const fonts = output.cos.resolveDict(dictGet(resources, "Font")!);
      assert.ok(fonts?.entries.some(entry => {
        const font = output.cos.resolveDict(entry.value), name = font && dictGet(font, "BaseFont");
        return name?.kind === "name" && name.decoded === "Helvetica";
      }));
      const images = page.evaluateDisplayList().images;
      assert.equal(images.length, 1);
      assert.deepEqual([images[0]!.width, images[0]!.height], [2, 3]);
      assert.deepEqual(images[0]!.decodedRgba!.filter((_, index) => index % 4 !== 3), f.samples);
    }
    await f.clean(false);
    memoryBudget.reserve(64 * 1024 * 1024)();
    assert.equal(memoryBudget.live, 0);
  } finally { await f.fs.destroy(); }
});

it("preserves memory held by another caller and succeeds after it is released", async () => {
  const f = await fixture(), memoryBudget = budget(), held = 64 * 1024 * 1024 - 512, release = memoryBudget.reserve(held);
  try {
    try {
      await assert.rejects(async () => createPdfseparateCommand().execute({ ...f.context, memoryBudget }), /working-memory/);
      assert.equal(memoryBudget.live, held); await f.clean();
    } finally { release(); }
    assert.equal((await createPdfseparateCommand().execute({ ...f.context, memoryBudget })).exitCode, 0);
    assert.equal(memoryBudget.live, 0); await f.clean(false);
  } finally { await f.fs.destroy(); }
});

it("admits staging through the same caller budget before publication", async t => {
  const f = await fixture(), memory = budget(), create = PdfStagedOutputs.create;
  let staging = false, denied = false;
  t.mock.method(PdfStagedOutputs, "create", (...args: Parameters<typeof create>) => {
    staging = true; return create(...args);
  });
  const memoryBudget = { reserve(bytes: number) {
    if (staging) { denied = true; throw new Error("shared working-memory limit"); }
    return memory.reserve(bytes);
  } };
  try {
    await assert.rejects(async () => createPdfseparateCommand().execute({ ...f.context, memoryBudget }), /working-memory/);
    assert.equal(denied, true); assert.ok(memory.reservations > 0); assert.equal(memory.live, 0); await f.clean();
  } finally { await f.fs.destroy(); }
});

it("accounts for the encrypted plaintext staging source", async t => {
  const f = await fixture(true), memory = budget(), fromStream = PdfFileSource.fromStream;
  let streams = 0;
  t.mock.method(PdfFileSource, "fromStream", (...args: Parameters<typeof fromStream>) => {
    streams++;
    assert.ok(args[3]?.memoryBudget, "every staging source must share caller admission");
    return fromStream(...args);
  });
  try {
    assert.equal((await createPdfseparateCommand().execute({ ...f.context, memoryBudget: memory })).exitCode, 0);
    assert.ok(streams > 2); assert.ok(memory.reservations > 0); assert.equal(memory.live, 0); await f.clean(false);
  } finally { await f.fs.destroy(); }
});

for (const mode of ["cancel", "write failure"] as const) it(`releases admission and staging after ${mode}`, async () => {
  const f = await fixture(), memoryBudget = budget(), failure = new Error(mode), write = f.fs.write!;
  let triggered = false;
  f.fs.write = async (...args: Parameters<typeof write>) => {
    assert.ok(memoryBudget.live > 0); triggered = true;
    if (mode === "write failure") throw failure;
    const count = await write.apply(f.fs, args); f.controller.abort(failure); return count;
  };
  try {
    await assert.rejects(async () => createPdfseparateCommand().execute({ ...f.context, memoryBudget }), error => error === failure);
    assert.equal(triggered, true); assert.ok(memoryBudget.reservations > 0); assert.equal(memoryBudget.live, 0); await f.clean();
  } finally { await f.fs.destroy(); }
});

it("releases admission and preserves seeded outputs after publication fails", async () => {
  const f = await fixture(), memoryBudget = budget(), failure = new Error("output write failure");
  const context = { ...f.context, memoryBudget };
  let writes = 0;
  bindFileOutputBudget(context, sink => ({ async write(bytes) {
    writes++; assert.ok(memoryBudget.live > 0); await sink.write(bytes); throw failure;
  } }));
  try {
    await assert.rejects(async () => createPdfseparateCommand().execute(context), error => error === failure);
    assert.ok(writes > 0); assert.equal(memoryBudget.live, 0); await f.clean();
  } finally { await f.fs.destroy(); }
});
