import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { defaultStorageCacheBytes } from "@poe-code/safe-fs/storage";
import { PdfMemoryBudget } from "../memory-budget.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { PdfFileSource } from "../source.js";
import { PdfRetainedDecodedImage } from "./retained-decoded-image.js";

const input = new Uint8Array(readFileSync(new URL("../fixtures/image-placement-budget.pdf", import.meta.url)));
// Original 4x3 RGB source, independently confirmed by native pdfimages extraction.
const expected = Buffer.from("000000ff1f4771ff3e8ee2ff5dd553ff7c1cc4ff9b6335ffbaaaa6ffd9f117fff83888ff177ff9ff36c66aff550ddbff", "hex");

it.each(["open", "rows", "cancel", "decoder limit", "working limit", "staging limit", "unshared"])(
  "accounts retained image storage and cleans every owner: %s", async mode => {
    const fs = createMemoryFuseFileSystem();
    const opened = vi.spyOn(fs, "open"), created = vi.spyOn(fs, "create");
    const snapshots = vi.spyOn(fs, "openSnapshot");
    const anonymous = vi.spyOn(fs, "createAnonymous"), released = vi.spyOn(fs, "release");
    const directories = vi.spyOn(fs, "opendir"), releasedDirectories = vi.spyOn(fs, "releasedir");
    await mkdirFusePath(fs, "/scratch");
    await writeFuseFile(fs, "/input.pdf", input);
    const sentinel = new TextEncoder().encode("KEEP");
    await writeFuseFile(fs, "/keep", sentinel);
    const memory = new PdfMemoryBudget((mode === "unshared" ? 64 : 2) * 1024 * 1024);
    const outerOwner = new PdfMemoryBudget(mode === "decoder limit" ? 20_000 : memory.maxMemoryBytes, memory);
    const storage = { fs, directory: "/scratch", memoryBudget: memory };
    const source = await PdfFileSource.open(fs, "/input.pdf", { memoryBudget: memory, chunkBytes: 4096 });
    const document = await PdfRetainedDocument.open(source, storage);
    const images = document.images();
    let image: PdfRetainedDecodedImage | undefined;
    const charges: number[] = [];
    try {
      const entry = await images.next();
      expect(entry.done).toBe(false);
      const controller = new AbortController();
      const opening = PdfRetainedDecodedImage.open(document, entry.value!,
        mode === "unshared" ? { fs, directory: "/scratch" } : storage, {
          applyMasks: false, signal: controller.signal,
          maxWorkingBytes: mode === "working limit" ? 12_288 : 16 * 1024 * 1024,
          ...(mode === "staging limit" ? { maxStagingBytes: 44 } : {}),
          onAllocation(bytes) { outerOwner.reserve(bytes); charges.push(bytes); },
        });
      if (mode === "working limit" || mode === "staging limit") {
        await expect(opening).rejects.toThrow(mode === "working limit" ? "working byte limit" : "staging byte limit");
      } else {
        image = await opening;
        expect(charges).toContain(4096 * 3);
        expect(charges.includes(defaultStorageCacheBytes)).toBe(mode === "unshared");
        expect(outerOwner.liveBytes).toBeGreaterThanOrEqual(4096 * 3);
        if (mode === "cancel") controller.abort(new Error("cancel after decoder open"));
        if (mode === "cancel" || mode === "decoder limit") {
          await expect(image.rows().next()).rejects.toThrow(mode === "cancel" ? "cancel after decoder open" : "working-memory byte limit");
        } else if (mode === "rows" || mode === "unshared") {
          const rows: Uint8Array[] = [];
          for await (const row of image.rows()) rows.push(row.slice());
          expect(Buffer.concat(rows)).toEqual(expected);
        }
        const retained = outerOwner.liveBytes;
        await image.close();
        // The void callback transfers credits to the enclosing owner, not image.close().
        expect(outerOwner.liveBytes).toBe(retained);
      }
      outerOwner.close();
    } finally {
      await image?.close();
      outerOwner.close();
      await images.return();
      await document.close();
      await source.close();
    }
    expect(memory.liveBytes).toBe(0);
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
    expect(await readFuseFile(fs, "/input.pdf")).toEqual(input);
    expect(await readFuseFile(fs, "/keep")).toEqual(sentinel);
    expect(released.mock.calls.length).toBe(opened.mock.calls.length + snapshots.mock.calls.length + created.mock.calls.length + anonymous.mock.calls.length);
    expect(releasedDirectories.mock.calls.length).toBe(directories.mock.calls.length);
    await fs.destroy();
  },
);
