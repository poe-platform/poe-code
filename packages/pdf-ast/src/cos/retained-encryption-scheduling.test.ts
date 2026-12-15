import { createDecipheriv } from "node:crypto";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { expect, it, vi } from "vitest";
import { cosStream } from "../ast.js";
import { PdfDocument } from "../document.js";
import { PdfMemoryBudget } from "../memory-budget.js";
import { PdfFileSource } from "../source.js";
import * as cryptoPrimitives from "./crypto-primitives.js";
import { parseCosDocument } from "./parser.js";
import { createPdfEncryption } from "./security.js";
import { encryptRetainedPdfChunks } from "./retained-encryption.js";

it.each([15, 16, 16383, 16384, 16385, 262143, 262144, 262145, 2097169])("batches retained encryption of %i bytes with frozen clocks", async length => {
  const document = PdfDocument.create(); document.addPage(); document.setTitle("Preserved encryption");
  // Authenticate once, then reuse the same security dictionary and file key.
  const original = parseCosDocument(document.save({ encrypt: { userPassword: "reader", ownerPassword: "owner", encryptMetadata: false, permissions: { copy: false } } }), { password: "reader" });
  const plaintext = Uint8Array.from({ length }, (_, i) => i * 31 % 251);
  const reference = document.cos.allocateObject(cosStream(plaintext));
  const input = document.save(), fs = createMemoryFuseFileSystem(), memoryBudget = new PdfMemoryBudget(2 * 1024 * 1024);
  await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input", input);
  const source = await PdfFileSource.open(fs, "/input", { memoryBudget });
  let encrypted = 0, previous = 0;
  const batches: number[] = [], ciphertext: Uint8Array[] = [];
  let decipher: ReturnType<typeof createDecipheriv> | undefined;
  const aes = cryptoPrimitives.aesCbcEncrypt;
  const cipher = vi.spyOn(cryptoPrimitives, "aesCbcEncrypt").mockImplementation((key, iv, bytes, final = true) => {
    const result = aes(key, iv, bytes, final);
    // The payload is the only stream this large. Verify its complete ciphertext
    // with Node's independent AES implementation, including chaining and padding.
    if (encrypted < length && bytes.length === Math.min(length - encrypted, 16384)) {
      decipher ??= createDecipheriv("aes-256-cbc", key, iv);
      ciphertext.push(result);
      encrypted += bytes.length;
    }
    return result;
  });
  const timeout = globalThis.setTimeout;
  const timers = vi.spyOn(globalThis, "setTimeout").mockImplementation((callback, delay, ...args) => {
    if (encrypted > previous) { batches.push(encrypted - previous); previous = encrypted; }
    return timeout(callback, delay, ...args);
  });
  const clock = vi.spyOn(performance, "now").mockReturnValue(100);
  const date = vi.spyOn(Date, "now").mockReturnValue(100);
  try {
    const chunks = [];
    for await (const chunk of encryptRetainedPdfChunks(source, { fs, directory: "/scratch", memoryBudget }, { encryption: original.encryption })) chunks.push(chunk);
    // The retained input reader also yields once per MiB.
    expect(batches.length).toBeLessThanOrEqual(Math.ceil(length / 262144) + Math.floor(length / 1048576));
    if (length > 262144) expect(batches.length).toBeGreaterThan(0);
    expect(batches.every(bytes => bytes <= 262144)).toBe(true);
    expect(decipher).toBeDefined();
    expect(Buffer.concat([decipher!.update(Buffer.concat(ciphertext)), decipher!.final()]).equals(Buffer.from(plaintext))).toBe(true);
    const output = new Uint8Array(Buffer.concat(chunks));
    const parsed = parseCosDocument(output, { password: "reader" });
    expect(Buffer.from(parsed.getDecodedStream(reference.objectNumber)!).equals(Buffer.from(plaintext))).toBe(true);
    expect(parsed.encryption).toEqual(original.encryption);
    expect(createPdfEncryption({ encryption: parsed.encryption }).encryptDict).toEqual(createPdfEncryption({ encryption: original.encryption }).encryptDict);
    expect(PdfDocument.load(output, { password: "owner" }).getMetadata().title).toBe("Preserved encryption");
    expect(Buffer.from(await readFuseFile(fs, "/input")).equals(Buffer.from(input))).toBe(true);
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
  } finally {
    cipher.mockRestore(); timers.mockRestore(); clock.mockRestore(); date.mockRestore();
    await source.close(); await fs.destroy();
  }
  expect(memoryBudget.liveBytes).toBe(0);
});

it.each(["timer", "signal", "memory", "output"])("cleans unpublished ciphertext after %s refusal during encryption", async mode => {
  const document = PdfDocument.create(); document.addPage();
  document.cos.allocateObject(cosStream(new Uint8Array(1048577).fill(199)));
  const input = document.save(), fs = createMemoryFuseFileSystem(), memoryBudget = new PdfMemoryBudget(2 * 1024 * 1024);
  await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input", input);
  const source = await PdfFileSource.open(fs, "/input", { memoryBudget });
  const controller = new AbortController(), reason = new Error("cancel encryption");
  let blocks = 0, published = 0, held: (() => void) | undefined, timer: ReturnType<typeof setTimeout> | undefined;
  const aes = cryptoPrimitives.aesCbcEncrypt;
  const cipher = vi.spyOn(cryptoPrimitives, "aesCbcEncrypt").mockImplementation((key, iv, bytes, final = true) => {
    const result = aes(key, iv, bytes, final);
    if (!final && bytes.length === 16384 && ++blocks === 1) {
      if (mode === "timer") timer = setTimeout(() => controller.abort(reason), 0);
      if (mode === "signal") controller.abort(reason);
      if (mode === "memory") held = memoryBudget.reserve(memoryBudget.maxMemoryBytes - memoryBudget.liveBytes);
    }
    return result;
  });
  const clock = vi.spyOn(performance, "now").mockReturnValue(100);
  const date = vi.spyOn(Date, "now").mockReturnValue(100);
  try {
    const consume = async () => {
      for await (const chunk of encryptRetainedPdfChunks(source, { fs, directory: "/scratch", memoryBudget }, {
        signal: controller.signal, maxOutputBytes: mode === "output" ? 131072 : 2097152,
      })) published += chunk.length;
    };
    if (mode === "timer" || mode === "signal") await expect(consume()).rejects.toBe(reason);
    else await expect(consume()).rejects.toThrow(mode === "memory" ? "working-memory" : "byte limit");
    expect(blocks).toBeGreaterThan(0);
    if (mode === "signal") expect(blocks).toBe(1);
    if (mode === "timer") expect(blocks).toBeLessThanOrEqual(16);
    expect(published).toBe(0);
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
    expect(Buffer.from(await readFuseFile(fs, "/input")).equals(Buffer.from(input))).toBe(true);
  } finally {
    clearTimeout(timer); held?.(); cipher.mockRestore(); clock.mockRestore(); date.mockRestore();
    await source.close(); await fs.destroy();
  }
  expect(memoryBudget.liveBytes).toBe(0);
});
