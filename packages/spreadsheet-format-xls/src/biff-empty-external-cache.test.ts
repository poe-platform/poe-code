import { expect, it, vi } from "vitest";
import { createEngine } from "@poe-code/spreadsheet-engine";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readBiff } from "./biff.js";
import { xlsFormat } from "./index.js";

const context = { signal: new AbortController().signal, own() {}, environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 1000000, outputBytes: 1000000, cells: 1000, sheets: 10, operations: 10000 } };
const record = (opcode: number, bytes: number[]) => [opcode & 255, opcode >> 8, bytes.length & 255, bytes.length >> 8, ...bytes];
// The add-in VirtualPath and empty XCT found in readxl's datasets.xls.
const path = "\u0001\u0006SaveAsAdobePDF.xlam";
const supbook = [1, 0, path.length, 0, 0, ...new TextEncoder().encode(path), 6, 0, 0, ...new TextEncoder().encode("Sheet1")];
function fixture(xct: number[], extra: number[] = [], book = supbook) {
  return Uint8Array.from([
    ...record(0x809, [0, 6, 5, 0]), ...record(0x1ae, book), ...record(0x59, xct), ...extra,
    ...record(0x1ae, [1, 0, 1, 4]), ...record(10, []), ...record(0x809, [0, 6, 16, 0]),
    ...record(0x203, [0, 0, 0, 0, 0, 0, ...new Uint8Array(new Float64Array([42]).buffer)]), ...record(10, [])
  ]);
}

it.each([false, true])("reads local cells past an unsupported add-in's empty cache (range: %s)", async range => {
  const bytes = fixture([0, 0, 0, 0]), diagnostic = vi.fn();
  const fs = createMemoryFuseFileSystem();
  const engine = createEngine({ formats: [xlsFormat], workingFiles: { fs, directory: "/" } });
  try {
    const book = range ? await engine.readWorkbook({ kind: "range", source: { size: bytes.length,
      async read(offset, length) { return bytes.subarray(offset, offset + length); } } },
    { importType: "Gnumeric_Excel:excel" }, { signal: context.signal, diagnostic })
      : await readBiff(bytes, { ...context, diagnostic });
    expect(book.sheets).toHaveLength(1);
    expect(book.sheets[0]!.cells).toEqual([expect.objectContaining({ row: 0, column: 0, value: { kind: "number", value: 42 } })]);
    expect(diagnostic).toHaveBeenCalledWith(expect.objectContaining({ code: "biff-loss-warning", severity: "warning",
      message: expect.stringContaining("SUPBOOK") }));
    const retained = book.unsupportedRecords!.find(record => record.kind === "SUPBOOK")!;
    expect(retained.data).toMatchObject({ bytes: Buffer.from(supbook).toString("hex") });
    expect(retained.data).not.toHaveProperty("externalNameDefinitions");
    expect(book.unsupportedRecords!.some(record => record.kind === "externalLink")).toBe(false);
  } finally { await engine.dispose(); await fs.destroy(); }
});

it.each([
  [fixture([1, 0, 0, 0]), "without workbook sheet"],
  [fixture([255, 255, 0, 0]), "without workbook sheet"],
  [fixture([0, 0, 1, 0]), "without workbook sheet"],
  [fixture([0, 0, 255, 255]), "without workbook sheet"],
  [fixture([0, 0, 0]), "truncated"],
  [fixture([], []), "truncated"],
  [fixture([0, 0, 0, 0], record(0x5a, [0, 0, 0, 0, 0, ...Array(8).fill(0)])), "without XCT"],
  [fixture([0, 0, 0, 0], [], [1, 0, 1, 4]), "without workbook sheet"],
  [fixture([0, 0, 0, 0], [], supbook.slice(0, -1)), "truncated"]
] as const)("rejects malformed unsupported-link caches (%#)", async (bytes, error) => {
  await expect(readBiff(bytes, context)).rejects.toThrow(error);
});
