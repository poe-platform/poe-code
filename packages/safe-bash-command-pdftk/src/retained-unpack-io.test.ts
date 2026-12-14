import { createHash } from "node:crypto";
import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import type { FuseFileSystem } from "@poe-code/safe-fs/contracts";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { defaultStorageCacheBytes } from "@poe-code/safe-fs/storage";
import { PdfDocument, PdfFileSource, cosArray, cosDict, cosStream, cosString, dictSet } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftkCommand } from "./index.js";

const MiB = 1024 * 1024;
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

function attachmentPdf(attachments: ReadonlyArray<readonly [string, Uint8Array]>): Uint8Array {
  const doc = PdfDocument.create(); doc.addPage();
  dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "AF", cosArray(attachments.map(([name, bytes]) => {
    const stream = doc.cos.allocateObject(cosStream(bytes, { compress: true }));
    return doc.cos.allocateObject(cosDict({ UF: cosString(name), EF: cosDict({ UF: stream }) }));
  })));
  return doc.save();
}

it.each([1, 4, 8, 12])("extracts %s MiB binary attachments with bounded staging roundtrips", async size => {
  const payload = new Uint8Array(size * MiB);
  for (let index = 0; index < payload.length; index++) payload[index] = (index * 31 + Math.floor(index / 65536)) % 256;
  for (const boundary of [4 * MiB, 8 * MiB]) if (boundary < payload.length) payload.set([0, 255, 17, 128], boundary - 2);
  const attachments = [["payload.bin", payload], ["empty Ω.bin", new Uint8Array()]] as const;
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/scratch"); await mkdirFusePath(fs, "/out"); await writeFuseFile(fs, "/in.pdf", attachmentPdf(attachments));
  let reads = 0, writes = 0, getattr = 0, opened = 0, closed = 0, pending = 0, peak = 0;
  const guarded = new Proxy(fs, { get(owner, key) {
    if (key === "read") return async (...args: Parameters<FuseFileSystem["read"]>) => { reads++; expect(args[3]).toBeLessThanOrEqual(4 * MiB); return owner.read(...args); };
    if (key === "getattr") return async (...args: Parameters<FuseFileSystem["getattr"]>) => { getattr++; return owner.getattr(...args); };
    if (key === "write") return async (...args: Parameters<NonNullable<FuseFileSystem["write"]>>) => {
      writes++; pending += args[3].buffer.byteLength; peak = Math.max(peak, pending);
      try { return await owner.write!(...args); } finally { pending -= args[3].buffer.byteLength; }
    };
    if (key === "createAnonymous") return async (...args: Parameters<NonNullable<FuseFileSystem["createAnonymous"]>>) => { opened++; return owner.createAnonymous!(...args); };
    if (key === "open") return async (...args: Parameters<FuseFileSystem["open"]>) => { opened++; return owner.open(...args); };
    if (key === "release") return async (...args: Parameters<FuseFileSystem["release"]>) => { closed++; return owner.release(...args); };
    const value = Reflect.get(owner, key); return typeof value === "function" ? value.bind(owner) : value;
  } });
  const args = createCommandArguments(["in.pdf", "unpack_files", "output", "out"]);
  const result = await createPdftkCommand().execute({ command: "pdftk", args: args.args, argumentValues: args, cwd: "/", env: { TMPDIR: "/scratch" }, fs: guarded, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write(bytes) { throw new Error(new TextDecoder().decode(bytes)); } } });
  expect(result.exitCode).toBe(0);
  for (const [name, bytes] of attachments) {
    const output = await readFuseFile(fs, `/out/${name}`);
    expect(output.length).toBe(bytes.length); expect(hash(output)).toBe(hash(bytes));
  }
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
  expect(opened).toBe(closed); expect(pending).toBe(0); expect(peak).toBeLessThanOrEqual(4 * MiB);
  // Include all temporary staging and source I/O, without a preferred block hint.
  expect(reads + writes + getattr, JSON.stringify({ reads, writes, getattr })).toBeLessThanOrEqual(32 + 8 * Math.ceil(size / 4));
});

it("replays unaligned duplicate ranges in filename order within the inherited cache budget", async () => {
  const attachments = [
    ["duplicate.bin", new Uint8Array(MiB + 1).fill(1)],
    ["middle.bin", new Uint8Array(4 * MiB + 3).fill(7)],
    ["duplicate.bin", new Uint8Array(3 * MiB + 5).fill(2)],
    ["empty Ω.bin", new Uint8Array()]
  ] as const;
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/scratch"); await mkdirFusePath(fs, "/out"); await writeFuseFile(fs, "/in.pdf", attachmentPdf(attachments));
  const publications: string[] = [], publish = fs.publish!.bind(fs);
  vi.spyOn(fs, "publish").mockImplementation((...args) => { publications.push(new TextDecoder().decode(args[1])); return publish(...args); });
  let peak = 0, stagedCache: Map<number, { bytes: Uint8Array }> | undefined;
  const read = PdfFileSource.prototype.read;
  const reads = vi.spyOn(PdfFileSource.prototype, "read").mockImplementation(async function (this: PdfFileSource, ...args) {
    const bytes = await read.call(this, ...args);
    if (this.chunkBytes === 4 * MiB) {
      const cache = Reflect.get(this, "cache") as Map<number, { bytes: Uint8Array }>;
      stagedCache = cache;
      const resident = [...cache.values()].reduce((sum, page) => sum + page.bytes.length, 0);
      peak = Math.max(peak, resident);
      expect(resident).toBeLessThanOrEqual(defaultStorageCacheBytes);
      expect(Reflect.get(this, "cachePages") * this.chunkBytes).toBe(defaultStorageCacheBytes);
    }
    return bytes;
  });
  const args = createCommandArguments(["in.pdf", "unpack_files", "output", "out"]);
  try {
    const result = await createPdftkCommand().execute({ command: "pdftk", args: args.args, argumentValues: args, cwd: "/", env: { TMPDIR: "/scratch" }, fs, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write(bytes) { throw new Error(new TextDecoder().decode(bytes)); } } });
    expect(result.exitCode).toBe(0);
    expect(publications).toEqual(["duplicate.bin", "middle.bin", "empty Ω.bin"]);
    for (const [name, bytes] of new Map(attachments)) expect(hash(await readFuseFile(fs, `/out/${name}`))).toBe(hash(bytes));
    expect(defaultStorageCacheBytes).toBe(8 * MiB); expect(peak).toBe(8 * MiB);
    expect(stagedCache).toBeDefined(); expect(stagedCache!.size).toBe(0);
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
  } finally { reads.mockRestore(); await fs.destroy(); }
});
