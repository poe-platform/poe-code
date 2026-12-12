import { expect } from "vitest";
import { Volume } from "memfs";
import { createEngine, runCommand, type Workbook, type Codec } from "../index.js";

export async function analyze(tool: string, properties: string[] = [], rows: (number | string)[][] = [[1,2],[2,4],[3,6],[4,8]]) {
  const volume = Volume.fromJSON({ "/input.fixture": "original", "/output.fixture": "keep" });
  const codec: Codec = { id: "fixture", description: "Original moments fixture", extensions: ["fixture"], probeContent: () => true,
    async read() { return { sheets: [{ id: "input", name: "Input", cells: rows.flatMap((values, row) => values.map((value, column) => ({ row, column,
      value: typeof value === "number" ? { kind: "number" as const, value } : { kind: "string" as const, value } }))) }] }; },
    async write(book) { return new TextEncoder().encode(JSON.stringify(book)); } };
  const diagnostics: string[] = [];
  const engine = createEngine({ codecs: [codec], environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 1000000, outputBytes: 1000000, cells: 10000, sheets: 10, operations: 1000000 },
    filesystem: { async read(uri) { return [new Uint8Array(volume.readFileSync(uri) as Uint8Array)]; }, async write(uri, bytes) { volume.writeFileSync(uri, bytes); } } });
  const result = await runCommand([...[tool, ...properties].map(value => `--tool-test=${value}`), "/input.fixture", "/output.fixture"], engine,
    { signal: new AbortController().signal, stdout: { async write() {} }, stderr: { async write(bytes) { diagnostics.push(new TextDecoder().decode(bytes)); } } });
  await engine.dispose();
  expect(diagnostics).toEqual([]);
  expect(result.exitCode).toBe(0);
  const book = JSON.parse(volume.readFileSync("/output.fixture", "utf8") as string) as Workbook;
  return { book, sheet: book.sheets[1]!, cell: (row: number, column: number) => book.sheets[1]!.cells.find(cell => cell.row === row && cell.column === column) };
}
