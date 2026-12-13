import { expect, it } from "vitest";
import { defaultSsconvertLimits, type CapabilityContext } from "@poe-code/spreadsheet-engine";
import type { Cell, Workbook } from "@poe-code/spreadsheet-ast";
import { writePlainCsvSource, writePlainCsvStream } from "./text-export.js";

it.each(["scan", "format", "sparse"])("observes a scheduled abort during CSV %s with memory-only input", async phase => {
  const controller = new AbortController(), reason = new Error("CSV deadline");
  let timer: ReturnType<typeof setTimeout> | undefined, consumed = 0, formatted = 0, closed = false;
  const cells: Cell[] = Array.from({ length: phase === "sparse" ? 2 : 512 }, (_, row) => ({
    row: phase === "sparse" ? row * 10000 : row, column: 0, value: { kind: "number", value: row }
  }));
  const book: Workbook = { sheets: [{ id: "s", name: "Data", cells }] };
  const context: CapabilityContext = { signal: controller.signal, limits: defaultSsconvertLimits,
    own() {}, clock: { now: () => 0 }, environment: { env: {}, locale: "C", timezone: "UTC" },
    formatting: { async format() {
      if (++formatted === 1 && phase !== "scan") timer = setTimeout(() => controller.abort(reason), 0);
      return "1";
    } }
  };
  const source = { metadata: { sheets: [{ ...book.sheets[0]!, cells: [] }] }, async *cells() {
    try { for (const cell of cells) {
      if (++consumed === 1) timer = setTimeout(() => controller.abort(reason), 0);
      yield cell;
    } } finally { closed = true; }
  } };
  try {
    const output = phase === "scan" ? writePlainCsvSource(source, [], context) : writePlainCsvStream(book, [], context);
    await expect((async () => { for await (const chunk of output) void chunk; })()).rejects.toBe(reason);
    expect(controller.signal.aborted).toBe(true);
    if (phase === "scan") { expect(consumed).toBeLessThan(cells.length); expect(closed).toBe(true); expect(formatted).toBe(0); }
    else expect(formatted).toBeLessThan(cells.length);
  } finally { clearTimeout(timer); }
});
