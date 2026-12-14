import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import type { FuseFileSystem, FuseInode } from "@poe-code/safe-fs/contracts";
import { mkdirFusePath, readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, PdfFileSource, PdfMemoryBudget, cosStream } from "@poe-code/pdf-ast";
import { encryptedOutput } from "./encrypted-output.js";

for (const mode of ["short", "read", "metadata", "mutation", "quota", "memory", "cancel-refill", "cancel-parse", "return", "owned"]) it(`cleans private encryption windows after ${mode}`, async t => {
  const doc = PdfDocument.create(); doc.addPage(); doc.setTitle("private source");
  doc.cos.allocateObject(cosStream(new Uint8Array(196613).fill(199)));
  const input = doc.save(); assert.ok(input.length > 3 * 65536);
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  const controller = new AbortController(), reason = new Error(`injected ${mode}`);
  const parent = new PdfMemoryBudget(2 * 1024 * 1024), budget = new PdfMemoryBudget(undefined, parent);
  let held: (() => void) | undefined, target: FuseInode | undefined, handles = 0, reads = 0, metadata = 0, writes = 0, peak = 0;
  const reserve = budget.reserve.bind(budget);
  t.mock.method(budget, "reserve", (bytes: number) => { const release = reserve(bytes); peak = Math.max(peak, budget.liveBytes); return release; });
  const guarded = new Proxy(fs, { get(owner, key) {
    if (key === "createAnonymous") return async (...args: Parameters<NonNullable<FuseFileSystem["createAnonymous"]>>) => {
      const result = await fs.createAnonymous!(...args); target ??= result.ino; handles++; return result;
    };
    if (key === "open") return async (...args: Parameters<FuseFileSystem["open"]>) => { const result = await fs.open(...args); handles++; return result; };
    if (key === "release") return async (...args: Parameters<FuseFileSystem["release"]>) => { await fs.release(...args); handles--; };
    if (key === "read") return async (...args: Parameters<FuseFileSystem["read"]>) => {
      if (args[0] === target && ++reads === 2) {
        if (mode === "read") throw reason;
        if (mode === "cancel-refill") controller.abort(reason);
      }
      if (mode === "short") args[3] = Math.min(args[3], 257);
      return fs.read(...args);
    };
    if (key === "getattr") return async (...args: Parameters<FuseFileSystem["getattr"]>) => {
      const stat = await fs.getattr(...args);
      if (args[0] === target && ++metadata === 4) {
        if (mode === "metadata") throw reason;
        if (mode === "mutation") return { ...stat, size: stat.size + 1n };
      }
      return stat;
    };
    if (key === "write") return async (...args: Parameters<NonNullable<FuseFileSystem["write"]>>) => {
      if (mode === "quota" && ++writes === 4) throw reason;
      return fs.write!(...args);
    };
    const value = Reflect.get(owner, key); return typeof value === "function" ? value.bind(owner) : value;
  } });
  let plaintext: PdfFileSource | undefined;
  const fromStream = PdfFileSource.fromStream;
  t.mock.method(PdfFileSource, "fromStream", async (...args: Parameters<typeof fromStream>) => {
    const source = await fromStream(...args);
    if (!plaintext) {
      plaintext = source;
      if (mode === "memory") held = parent.reserve(parent.maxMemoryBytes - parent.liveBytes - 65536);
      if (mode === "cancel-parse") {
        let nodes = 0; const retain = source.retainMemory.bind(source);
        t.mock.method(source, "retainMemory", (bytes: number) => { retain(bytes); if (++nodes === 3) controller.abort(reason); });
      }
    }
    return source;
  });
  const output = encryptedOutput((async function* () { yield input; })(), { fs: guarded, directory: "/scratch", memoryBudget: budget },
    { signal: controller.signal, maxOutputBytes: 1048576, revision: 6, userPassword: "reader" });
  const consume = async () => {
    const chunks = [];
    for await (const bytes of output) {
      if (mode === "return") break;
      if (mode === "owned") {
        assert.ok(plaintext);
        const first = await plaintext.read(0, 5), before = metadata;
        first.fill(0);
        assert.equal(new TextDecoder().decode(await plaintext.read(0, 5)), "%PDF-");
        assert.equal(metadata, before, "owned cache hits must not recheck metadata");
        break;
      }
      chunks.push(bytes);
    }
    if (mode === "short") assert.equal(PdfDocument.load(new Uint8Array(Buffer.concat(chunks)), { password: "reader" }).getMetadata().title, "private source");
  };
  try {
    if (["short", "return", "owned"].includes(mode)) await consume();
    else if (mode === "mutation") await assert.rejects(consume, /changed after sealing/);
    else if (mode === "memory") await assert.rejects(consume, /working-memory/);
    else await assert.rejects(consume, error => error === reason);
    assert.equal(handles, 0); assert.equal(budget.liveBytes, 0);
    assert.ok(peak < parent.maxMemoryBytes);
    assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
  } finally { await output.return(undefined); held?.(); }
  assert.equal(parent.liveBytes, 0);
});

for (const revision of [2, 3, 6] as const) it(`preserves revision ${revision} encryption across private window refills`, async () => {
  const document = PdfDocument.create(); document.addPage(); document.setTitle("encryption variants");
  document.cos.allocateObject(cosStream(new Uint8Array(65539).fill(79)));
  const input = document.save(), fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/scratch");
  const chunks = [];
  for await (const bytes of encryptedOutput((async function* () { yield input; })(), { fs, directory: "/scratch" },
    { revision, userPassword: "reader", ownerPassword: "owner", signal: new AbortController().signal, maxOutputBytes: 1048576 })) chunks.push(bytes);
  const output = new Uint8Array(Buffer.concat(chunks));
  assert.equal(PdfDocument.load(output, { password: "reader" }).getMetadata().title, "encryption variants");
  assert.equal(PdfDocument.load(output, { password: "owner" }).getPageCount(), 1);
  assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
});
