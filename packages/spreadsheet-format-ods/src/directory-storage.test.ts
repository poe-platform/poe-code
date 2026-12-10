import { expect, it, vi } from "vitest";
import { createEngine } from "@poe-code/spreadsheet-engine";
import { createMemoryFuseFileSystem, readFuseDirectory } from "@poe-code/safe-fs/core";
import { createZipCodec } from "@poe-code/office-package";
import { probeOdf } from "./odf.js";

it.each(["success", "write", "cancel", "invalid-late"])("externalizes ODF directory indexes and retires them on %s", async mode => {
  const fs = createMemoryFuseFileSystem(), write = fs.write!.bind(fs), release = fs.release.bind(fs), controller = new AbortController(), signal = controller.signal;
  const failure = new Error("directory spill failed");
  let bytesWritten = 0, maximum = 0, storesClosed = 0, handlesClosed = 0;
  expect(fs).not.toHaveProperty("readFile");
  expect(fs).not.toHaveProperty("writeFile");
  vi.spyOn(fs, "write").mockImplementation(async (...args) => {
    const bytes = args[3];
    bytesWritten += bytes.length; maximum = Math.max(maximum, bytes.length);
    if (mode === "write" || mode === "cancel") { if (mode === "cancel") controller.abort(failure); throw failure; }
    return write(...args);
  });
  vi.spyOn(fs, "release").mockImplementation(async (...args) => { handlesClosed++; await release(...args); });
  const zip = createZipCodec(), limits = { maxArchiveBytes: Infinity, maxEntryBytes: Infinity, maxTotalBytes: Infinity,
    maxMembers: Infinity, maxPathBytes: Infinity, maxDepth: Infinity, maxPaxBytes: Infinity, maxTextBytes: Infinity, chunkSize: 16384 };
  const entries = [];
  for (let i = 0; i < 200; i++) entries.push(await zip.makeZipEntry(i ? `unused/${i}.xml` : "mimetype", i ? new Uint8Array() : new TextEncoder().encode("application/vnd.oasis.opendocument.spreadsheet"), {
    modified: new Date("2000-01-01T00:00:00Z"), mode: mode === "invalid-late" && i === 199 ? 0o120777 : 0o100644, directory: false, symlink: mode === "invalid-late" && i === 199, compression: "store"
  }, limits, signal));
  const bytes = await zip.writeZipArchive({ entries, comment: new Uint8Array() }, limits, signal);
  const reused = new Uint8Array(257);
  const engine = createEngine({ workingFiles: { fs, directory: "/", cacheBytes: 16384 }, codecs: [{
    id: "ods", description: "ODF", extensions: [],
    async probeSource(source, context) {
      return probeOdf(source, { ...context, createWorkingStorage() {
        const store = context.createWorkingStorage!();
        return { ...store, async close() { storesClosed++; await store.close(); } };
      } });
    },
    async readSource() { expect(mode).toBe("success"); expect(storesClosed).toBeGreaterThan(0); return { sheets: [] }; }
  }] });
  const result = engine.readWorkbook({ kind: "range", source: { size: bytes.length, async read(position, maximum) {
    const length = Math.min(maximum, reused.length, bytes.length - position);
    reused.set(bytes.subarray(position, position + length)); return reused.subarray(0, length);
  } } }, {}, { signal });
  if (mode === "success") await result;
  else if (mode === "invalid-late") await expect(result).rejects.toThrow();
  else await expect(result).rejects.toBe(failure);
  expect(storesClosed).toBeGreaterThan(0);
  expect(bytesWritten).toBeGreaterThanOrEqual(16384); expect(maximum).toBeLessThanOrEqual(16384);
  expect(handlesClosed).toBe(1); expect(await readFuseDirectory(fs, "/")).toEqual([]);
  await engine.dispose();
});
