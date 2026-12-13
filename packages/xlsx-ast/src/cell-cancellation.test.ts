import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, readFuseDirectory } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { defaultSsconvertLimits, type CapabilityContext } from "@poe-code/spreadsheet-engine";
import { ZipStorageFailure } from "@poe-code/office-package";
import { createXlsxCellStorage } from "./cell-storage.js";

it.each(["write", "replay"])("observes timer cancellation during XLSX cell %s in memory storage", async phase => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cell deadline");
  const cleanups: (() => void | Promise<void>)[] = [];
  const context: CapabilityContext = { signal: controller.signal, limits: defaultSsconvertLimits,
    own(close) { cleanups.push(close); }, clock: { now: () => 0 }, environment: { env: {}, locale: "C", timezone: "UTC" },
    createWorkingStorage() { return new PagedStorage({ fs, cwd: "/", env: {}, signal: controller.signal }); }
  };
  let timer: ReturnType<typeof setTimeout> | undefined, work = 0;
  const sheet = createXlsxCellStorage(context).sheet(0);
  async function fill(cancel: boolean) {
    for (let row = 0; row < 512; row++) {
      await sheet.set(row, { row, column: 0, value: { kind: "number", value: row } });
      if (cancel && ++work === 1) timer = setTimeout(() => controller.abort(reason), 0);
    }
  }
  try {
    if (phase === "replay") await fill(false);
    const pending = phase === "write" ? fill(true) : (async () => {
      for await (const cell of sheet.values()) {
        void cell;
        if (++work === 1) timer = setTimeout(() => controller.abort(reason), 0);
      }
    })();
    await expect(pending).rejects.toMatchObject({ cause: reason } satisfies Partial<ZipStorageFailure>);
    expect(work).toBeGreaterThan(0); expect(work).toBeLessThan(512);
  } finally {
    clearTimeout(timer);
    for (const close of cleanups.reverse()) await close();
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
    await fs.destroy?.();
  }
});
