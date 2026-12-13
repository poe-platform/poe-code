import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem, readFuseDirectory } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { defaultSsconvertLimits, type CapabilityContext } from "@poe-code/spreadsheet-engine";
import { createXlsxWriter, readXlsx } from "./xlsx.js";
import * as styles from "./xlsx-styles.js";

it.each([false, true])("observes a timer started after XLSX parsing before row import completes (retained=%s)", async retained => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("row deadline");
  const cleanups: (() => void | Promise<void>)[] = [];
  const context: CapabilityContext = { signal: controller.signal, limits: defaultSsconvertLimits,
    own(close) { cleanups.push(close); }, environment: { env: {}, locale: "C", timezone: "UTC" }, clock: { now: () => 0 },
    ...(retained ? { createWorkingStorage() { return new PagedStorage({ fs, cwd: "/", env: {}, signal: controller.signal }); } } : {}) };
  const input = await createXlsxWriter("2008")({ sheets: [{ id: "s", name: "Data", cells: Array.from({ length: 512 }, (_, row) => ({
    row, column: 0, value: { kind: "number", value: row }
  })) }] }, [], { ...context, signal: new AbortController().signal });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const readStyles = styles.readXlsxStyles;
  const spy = vi.spyOn(styles, "readXlsxStyles").mockImplementation(async (...args) => {
    const result = await readStyles(...args);
    timer = setTimeout(() => controller.abort(reason), 0);
    return result;
  });
  try {
    await expect(readXlsx(input, context, true)).rejects.toBe(reason);
    expect(spy).toHaveBeenCalledOnce();
  } finally {
    clearTimeout(timer); spy.mockRestore();
    for (const close of cleanups.reverse()) await close();
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
    await fs.destroy?.();
  }
});
