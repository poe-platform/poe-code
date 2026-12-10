import { expect, test } from "vitest";
import { createEngine } from "@poe-code/spreadsheet-engine";
import { createMemoryFuseFileSystem, readFuseDirectory } from "@poe-code/safe-fs/core";
import type { Cell } from "@poe-code/spreadsheet-ast";
import { readBiff, readBiffWorkbookSource } from "./biff.js";

const context = { signal: new AbortController().signal, own() {}, environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 2e6, outputBytes: 2e6, cells: 100, sheets: 10, operations: 100 } };
const record = (opcode: number, body: number[]) => [opcode & 255, opcode >> 8, body.length & 255, body.length >> 8, ...body];

// Two earlier blanks are populated later; the third remains a styled blank.
const workbook = (strings: boolean) => Uint8Array.from([
  ...record(0x809, [0, 6, 16, 0]),
  ...record(0xe0, Array(20).fill(0)),
  ...record(0xe0, [0, 0, 2, 0, ...Array(16).fill(0)]),
  ...record(0x201, [0, 0, 0, 0, 0, 0]),
  ...record(0xbe, [0, 0, 1, 0, 0, 0, 1, 0, 2, 0]),
  ...(strings ? [
    ...record(0xfc, [2, 0, 0, 0, 2, 0, 0, 0, 1, 0, 0, 65, 1, 0, 0, 66]),
    ...record(0xfd, [0, 0, 0, 0, 1, 0, 0, 0, 0, 0]),
    ...record(0xfd, [0, 0, 1, 0, 1, 0, 1, 0, 0, 0])
  ] : record(0xbd, [0, 0, 0, 0, 1, 0, 170, 0, 0, 0, 1, 0, 174, 0, 0, 0, 1, 0])),
  ...record(10, [])
]);

for (const strings of [false, true]) for (const stored of [false, true]) test(`replaces earlier BLANK/MULBLANK cells with later ${strings ? "LABELSST" : "MULRK"} values (stored=${stored})`, async () => {
  const bytes = workbook(strings);
  let cells: Cell[];
  if (!stored) cells = [...(await readBiff(bytes, context)).sheets[0]!.cells];
  else {
    cells = [];
    const fs = createMemoryFuseFileSystem();
    const engine = createEngine({ workingFiles: { fs, directory: "/" }, codecs: [{ id: "fixture", description: "fixture", extensions: [],
      async readSource(range, ctx) {
        const source = (await readBiffWorkbookSource(range, ctx))!;
        for (let pass = 0; pass < 2; pass++) {
          cells = [];
          for await (const cell of source.cells(source.metadata.sheets[0]!.id)) cells.push(cell);
          expect(cells).toHaveLength(3);
        }
        return source.metadata;
      }
    }] });
    try { await engine.readWorkbook({ kind: "range", source: { size: bytes.length, async read(position, length) { return bytes.subarray(position, position + length); } } }, { importType: "fixture" }, { signal: context.signal }); }
    finally { await engine.dispose(); }
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
  }
  expect(cells.map(cell => [cell.column, cell.value, cell.format])).toEqual([
    [0, strings ? { kind: "string", value: "A" } : { kind: "number", value: 42 }, "0.00"],
    [1, strings ? { kind: "string", value: "B" } : { kind: "number", value: 43 }, "0.00"],
    [2, { kind: "blank" }, "0.00"]
  ]);
});
