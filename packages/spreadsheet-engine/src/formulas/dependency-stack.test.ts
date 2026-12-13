import { expect, it } from "vitest";
import { build } from "esbuild";
import { Miniflare } from "miniflare";
import { fileURLToPath } from "node:url";
import type { Workbook } from "@poe-code/spreadsheet-ast";
import type { CapabilityContext } from "../contracts.js";
import { recalculateWorkbook, recalculateWorkbookSteps } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal,
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 10_000_000, outputBytes: 10_000_000, cells: 20_000, sheets: 10, operations: 100, workbookWork: 10_000_000 },
  own() {}
};
function chain(size: number, forward = false): Workbook {
  return { sheets: [{ id: "chain", name: "Chain Ω", cells: Array.from({ length: size }, (_, row) => ({
    row, column: 0, value: { kind: "number" as const, value: 999999 }, cachedResult: { kind: "number" as const, value: 999999 },
    formula: (forward ? row === 0 : row === size - 1) ? "=1" : `=A${forward ? row : row + 2}+1`
  })) }, { id: "summary", name: "Summary", cells: [
    { row: 0, column: 0, value: { kind: "blank" }, formula: `='Chain Ω'!A${forward ? size : 1}` },
    { row: 0, column: 1, value: { kind: "blank" }, formula: "=SUM('Chain Ω'!A1:A10)" }
  ] }] };
}
it.each([2000, 10000])("refreshes every cached result in a reverse chain of %i cells", size => {
  const result = recalculateWorkbook(chain(size), context, true);
  for (const cell of result.sheets[0]!.cells) {
    expect(cell.value).toEqual({ kind: "number", value: size - cell.row });
    expect(cell.cachedResult).toEqual(cell.value);
  }
  expect(result.sheets[1]!.cells.map(cell => cell.value)).toEqual([
    { kind: "number", value: size }, { kind: "number", value: size * 10 - 45 }
  ]);
});
it("preserves forward-order calculation", () => {
  const result = recalculateWorkbook(chain(2000, true), context, true);
  expect(result.sheets[0]!.cells.every(cell => cell.value.kind === "number" && cell.value.value === cell.row + 1)).toBe(true);
  expect(result.sheets[1]!.cells.map(cell => cell.value)).toEqual([{ kind: "number", value: 2000 }, { kind: "number", value: 55 }]);
});
it("keeps explicit dependency depth and work ceilings", () => {
  expect(() => recalculateWorkbook(chain(2000), { ...context, limits: { ...context.limits, formulaDependencyDepth: 100 } }, true))
    .toThrow("formula dependency depth limit exceeded");
  expect(() => recalculateWorkbook(chain(2000), { ...context, limits: { ...context.limits, workbookWork: 100 } }, true))
    .toThrow("workbook work limit exceeded");
});
it("yields within a dependency traversal so cancellation can stop before its first result", () => {
  const controller = new AbortController(), reason = new Error("cancel dependency traversal");
  let started = false;
  const steps = recalculateWorkbookSteps(chain(10000), { ...context, signal: controller.signal }, true, undefined, undefined, () => { started = true; });
  while (!started) expect(steps.next().done).toBe(false);
  controller.abort(reason);
  expect(() => steps.next()).toThrow(reason);
});
it("does not replay completed volatile or external expressions while resolving dependencies", () => {
  let randomCalls = 0, externalCalls = 0;
  const book: Workbook = { sheets: [{ id: "s", name: "S", cells: [
    { row: 0, column: 0, value: { kind: "blank" }, formula: '=RAND()+[other]S!A1+A2+A3' },
    { row: 1, column: 0, value: { kind: "blank" }, formula: '=2' },
    { row: 2, column: 0, value: { kind: "blank" }, formula: '=3' }
  ] }] };
  const result = recalculateWorkbook(book, { ...context,
    random: { next() { randomCalls++; return .5; } },
    externalReferences: { resolve() { externalCalls++; return { kind: "number", value: 4 }; } }
  }, true);
  expect(result.sheets[0]!.cells[0]!.value).toEqual({ kind: "number", value: 9.5 });
  expect([randomCalls, externalCalls]).toEqual([1, 1]);
});
it("traverses dynamic and lazy references without evaluating an unselected self reference", () => {
  const book = chain(2000);
  const sheet = book.sheets[0]!;
  const input = { ...book, sheets: [{ ...sheet, cells: sheet.cells.map(cell => ({ ...cell,
    formula: cell.row === 1999 ? '=IF(FALSE,SUM(A2000),1)' : `=IF(TRUE,INDIRECT("A${cell.row + 2}")+1,A${cell.row + 1})`
  })) }, book.sheets[1]!] };
  const result = recalculateWorkbook(input, context, true);
  expect(result.sheets[0]!.cells.every(cell => cell.value.kind === "number" && cell.value.value === 2000 - cell.row)).toBe(true);
});
it("visits a wide aggregate once within a linear work budget", () => {
  const size = 2000;
  const book: Workbook = { sheets: [{ id: "s", name: "S", cells: [
    { row: 0, column: 1, value: { kind: "blank" }, formula: `=SUM(A1:A${size})` },
    ...Array.from({ length: size }, (_, row) => ({ row, column: 0, value: { kind: "blank" as const }, formula: '=1' }))
  ] }] };
  expect(recalculateWorkbook(book, { ...context, limits: { ...context.limits, workbookWork: 250_000 } }, true).sheets[0]!.cells[0]!.value)
    .toEqual({ kind: "number", value: size });
});

it("recalculates deep chains and cancels within traversal in workerd without Node compatibility", async () => {
  const bundle = await build({
    stdin: { resolveDir: fileURLToPath(new URL("../../../../", import.meta.url)), contents: `
      import { recalculateWorkbook } from './packages/spreadsheet-engine/src/formulas/recalculation.ts';
      export default { async fetch(request) {
        const { book, limits, cancel } = await request.json();
        const controller = new AbortController(); let evaluated = 0;
        try {
          const result = await recalculateWorkbook(book, {
            signal: controller.signal, limits, own() {},
            environment: { env: {}, locale: 'C', timezone: 'UTC' }
          }, true, undefined, undefined, () => {
            if (++evaluated === 1 && cancel) setTimeout(() => controller.abort(new Error('stop traversal')), 0);
          });
          return Response.json({ book: result, node: typeof process !== 'undefined' });
        } catch (error) { return Response.json({ error: error.message, evaluated }); }
      }};` },
    bundle: true, write: false, platform: "browser", conditions: ["workerd"], format: "esm",
    outdir: "out/dependency-stack-worker", loader: { ".wasm": "copy" }, logLevel: "silent"
  });
  const worker = new Miniflare({ cf: false, compatibilityDate: "2026-07-01", modules: true, script: bundle.outputFiles[0]!.text });
  try {
    for (const size of [2000, 10000]) {
      const response = await worker.dispatchFetch("https://calculation/", { method: "POST", body: JSON.stringify({ book: chain(size), limits: context.limits }) });
      const result = await response.json() as { book: Workbook; node: boolean };
      expect(result.node).toBe(false);
      expect(result.book.sheets[0]!.cells.every(cell => cell.value.kind === "number" && cell.value.value === size - cell.row &&
        cell.cachedResult?.kind === "number" && cell.cachedResult.value === size - cell.row)).toBe(true);
      expect(result.book.sheets[1]!.cells.map(cell => cell.value)).toEqual([{ kind: "number", value: size }, { kind: "number", value: size * 10 - 45 }]);
    }
    const response = await worker.dispatchFetch("https://calculation/", { method: "POST", body: JSON.stringify({ book: chain(10000), limits: context.limits, cancel: true }) });
    const result = await response.json() as { error: string; evaluated: number };
    expect(result.error).toBe("stop traversal");
    expect(result.evaluated).toBeGreaterThan(0);
    expect(result.evaluated).toBeLessThan(10000);
  } finally { await worker.dispose(); }
});
