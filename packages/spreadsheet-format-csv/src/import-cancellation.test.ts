import { expect, it } from "vitest";
import { defaultSsconvertLimits, type CapabilityContext } from "@poe-code/spreadsheet-engine";
import type { Cell } from "@poe-code/spreadsheet-ast";
import { readText, finishTextImport } from "./text.js";
import { readTextSource, readTextWorkbookSource } from "./text-source.js";
import { createTextColumnInference, inferTextColumns } from "./text-values.js";

const field = ' long, "quoted" é 😀\r\ntext '.repeat(800);
const cells: Cell[] = Array.from({ length: 4 }, (_, row) => ({ row, column: 0, value: { kind: "string", value: field } }));
const bytes = new TextEncoder().encode(cells.map(() => '"' + field.replaceAll('"', '""') + '"\r\n').join(""));
const range = { size: bytes.length, async read(offset: number, maximum: number) { return bytes.subarray(offset, offset + maximum); } };

it.each(["buffered", "range", "replay", "finish", "inference", "apply"])("lets timers cancel long fields during %s import", async mode => {
  const controller = new AbortController(), reason = new Error("text import deadline");
  const context: CapabilityContext = { signal: controller.signal, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }, inputFilename: "input.csv", own() {} };
  const book = { sheets: [{ id: "s1", name: "Data", cells }] };
  // Admit grammar before scheduling to exercise replay independently of admission.
  const source = mode === "replay" ? await readTextWorkbookSource(range, context) : undefined;
  const inference = createTextColumnInference(book, context, 4);
  if (mode === "apply") for (const cell of cells) await inference.observe(cell);
  let heartbeat = 0;
  let timer = setTimeout(() => {
    heartbeat++;
    timer = setTimeout(() => { heartbeat++; controller.abort(reason); }, 0);
  }, 0);
  try {
    await expect((async () => {
      if (mode === "buffered") return readText(bytes, context);
      if (mode === "range") return readTextSource(range, context);
      if (mode === "finish") return finishTextImport(book, cells, 4, 0, 1, false, context);
      if (mode === "inference") return inferTextColumns(cells, book, context, 4);
      if (mode === "apply") { await inference.apply(cells[0]!); return; }
      for await (const cell of source!.cells("s1")) void cell;
    })().then(() => undefined)).rejects.toBe(reason);
    expect(heartbeat).toBe(2);
  } finally { clearTimeout(timer); }
});
