import { expect, it, vi } from "vitest";
import { IntegerTable } from "@poe-code/safe-fs/storage";
import { defaultSsconvertLimits } from "@poe-code/spreadsheet-engine";
import { createXlsxWriter } from "./xlsx.js";

it("delivers timer cancellation during finite styled-blank indexing and closes scratch", async () => {
  const controller = new AbortController(), reason = new Error("coordinate deadline");
  const backing = new Uint8Array(1024 * 1024);
  let end = 8, closed = 0, lookups = 0, timer: ReturnType<typeof setTimeout> | undefined;
  const get = IntegerTable.prototype.get;
  const spy = vi.spyOn(IntegerTable.prototype, "get").mockImplementation(function (this: IntegerTable, key) {
    if (++lookups === 1) timer = setTimeout(() => controller.abort(reason), 0);
    return get.call(this, key);
  });
  try {
    await expect(createXlsxWriter("2008")({ sheets: [{ id: "s", name: "Data", cells: [], unsupportedRecords: [
      { source: "sylk", kind: "Styles", disposition: "retained", data: { name: "Styles", children: [
        { name: "StyleRegion", attributes: { startRow: "0", endRow: "2047", startCol: "0", endCol: "0" },
          children: [{ name: "Style", attributes: { Format: "0.00" }, children: [] }] }
      ] } }
    ] }] }, [], { signal: controller.signal, own() {}, limits: defaultSsconvertLimits,
      environment: { env: {}, locale: "C", timezone: "UTC" }, createWorkingStorage() { return {
        allocate(length) { const at = end; end += length; expect(end).toBeLessThan(backing.length); return at; },
        async read(at, length) { return backing.subarray(at, at + length); },
        async write(at, bytes) { backing.set(bytes, at); }, async close() { closed++; }
      }; }
    })).rejects.toBe(reason);
    expect(lookups).toBeGreaterThan(0); expect(lookups).toBeLessThan(512); expect(closed).toBe(1);
  } finally { clearTimeout(timer); spy.mockRestore(); }
});
