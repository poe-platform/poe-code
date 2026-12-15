import { expect, it, vi } from "vitest";
import { utils, write } from "@e965/xlsx";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { PagedStorage, PagedStorageCache } from "@poe-code/safe-fs/storage";
import { defaultSsconvertLimits, type CapabilityContext, type Cleanup } from "@poe-code/spreadsheet-engine";
import { probeXlsx } from "./xlsx.js";

const workbook = utils.book_new();
utils.book_append_sheet(workbook, utils.aoa_to_sheet([[42]]), "Data");
const fixture: Uint8Array = write(workbook, { type: "buffer", bookType: "xlsx" });

it.each(["decode", "unused", "cancel", "read-error", "revision", "corrupt", "malformed", "not-xlsx", "zip-limit", "xml-limit", "ownership"])(
  "cleans a prepared XLSX package after %s without skipping validation", async mode => {
    const fs = createMemoryFuseFileSystem(), cache = new PagedStorageCache(1);
    const created = vi.spyOn(fs, "createAnonymous"), released = vi.spyOn(fs, "release");
    const storages: PagedStorage[] = [];
    const controller = new AbortController(), reason = new Error(mode), cleanups: Cleanup[] = [];
    const bytes = Buffer.from(fixture);
    if (mode === "malformed") bytes[0] = 0;
    if (mode === "not-xlsx") {
      for (let at = bytes.indexOf("xl/workbook.xml"); at !== -1; at = bytes.indexOf("xl/workbook.xml", at + 1))
        bytes.set(Buffer.from("xl/notebook.xml"), at);
    }
    let reads = 0, failRead = false, revision = 0;
    const admittedRevision = revision;
    const source = { size: bytes.length, async read(position: number, maximum: number) {
      reads++;
      if (failRead || revision !== admittedRevision) throw reason;
      return bytes.subarray(position, position + maximum);
    } };
    const context: CapabilityContext = { signal: controller.signal,
      limits: { ...defaultSsconvertLimits, ...(mode === "zip-limit" ? { zipEntries: 1 } : {}),
        ...(mode === "xml-limit" ? { workbookNodes: 1 } : {}) },
      environment: { env: {}, locale: "C", timezone: "UTC" },
      own(close) { if (mode === "ownership" && reads) throw reason; cleanups.push(close); },
      createWorkingStorage() {
        const storage = new PagedStorage({ fs, cwd: "/", env: {}, signal: controller.signal }, undefined, cache);
        vi.spyOn(storage, "close"); storages.push(storage); return storage;
      }
    };
    try {
      const pending = probeXlsx(source, context, true);
      if (mode === "ownership") { await expect(pending).rejects.toThrow("ownership"); return; }
      if (mode === "zip-limit") { await expect(pending).rejects.toMatchObject({ code: "resource-limit" }); return; }
      const prepared = await pending;
      if (mode === "malformed" || mode === "not-xlsx") { expect(prepared).toBe(false); return; }
      expect(prepared).not.toBe(false);
      if (!prepared) throw new Error("XLSX probe failed");
      const probedReads = reads;
      if (mode === "unused") {
        for (const close of cleanups.reverse()) await close();
        cleanups.length = 0;
        await expect(prepared.readSource()).rejects.toThrow("closed");
        expect(reads).toBe(probedReads);
      } else if (mode === "cancel") {
        controller.abort(reason);
        await expect(prepared.readSource()).rejects.toBe(reason);
        expect(reads).toBe(probedReads);
      } else if (mode === "read-error" || mode === "revision") {
        // A verified retained source must continue checking its revision on reads.
        if (mode === "revision") revision++;
        else failRead = true;
        await expect(prepared.readSource()).rejects.toBe(reason);
        expect(reads).toBe(probedReads + 1);
      } else if (mode === "corrupt") {
        const at = bytes.indexOf("<workbook ");
        expect(at).toBeGreaterThan(0);
        bytes[at + 1] = 33;
        await expect(prepared.readSource()).rejects.toMatchObject({ code: "io" });
      } else if (mode === "xml-limit") {
        await expect(prepared.readSource()).rejects.toMatchObject({ code: "resource-limit" });
      } else {
        const decoded = await prepared.readSource();
        expect(decoded.sheets[0]!.cells[0]!.value).toEqual({ kind: "number", value: 42 });
        await expect(prepared.readSource()).rejects.toThrow("closed");
      }
    } finally {
      for (const close of cleanups.reverse()) await close();
      expect(storages.length).toBeGreaterThan(0);
      for (const storage of storages) expect(storage.close).toHaveBeenCalled();
      expect(released).toHaveBeenCalledTimes(created.mock.calls.length);
      expect(cache.residentBytes).toBe(0);
      await fs.destroy?.();
    }
  });
