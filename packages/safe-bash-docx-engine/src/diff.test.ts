import { expect, it, vi } from "vitest";
import { compareDocument } from "./diff.js";
import { DocumentBudget } from "./budget.js";
import { readArchive } from "./archive.js";
import { writeArchive } from "./archive-write.js";
import { paragraph, table, textFixture } from "../tests/fixtures/text.js";

it("ignores ZIP order, compression, timestamps and comments with default limits", async () => {
  const input = await textFixture(table([paragraph("12")]));
  const original = input.slice();
  const context = { signal: new AbortController().signal };
  const archive = await readArchive(input, context);
  const chunks: Uint8Array[] = [];
  await writeArchive({
    members: [...archive.members].reverse().map(member => ({ ...member, modified: new Date("2024-02-03T00:00:00Z") })),
    comment: new TextEncoder().encode("Repacked")
  }, { async write(bytes) { chunks.push(bytes.slice()); } }, { order: "input", compression: "deflate" }, context);
  const repacked = new Uint8Array(Buffer.concat(chunks));
  const repackedOriginal = repacked.slice();
  expect(repacked).not.toEqual(input);
  for (const mode of ["parts", "xml", "text", "structure"] as const) {
    await expect(compareDocument(input, repacked, context, { mode })).resolves.toMatchObject({ equal: true, differences: [] });
  }
  expect(input).toEqual(original);
  expect(repacked).toEqual(repackedOriginal);
});

it.each(["parts", "xml", "text", "structure"] as const)("compares %s with default, finite and maximum safe path limits", async mode => {
  const left = await textFixture(table([paragraph("12")]));
  const right = await textFixture(table([paragraph("18")]));
  const originals = [left.slice(), right.slice()];
  const work: number[] = [];
  for (const maxPathBytes of [undefined, 4096, Number.MAX_SAFE_INTEGER]) {
    const budget = new DocumentBudget();
    const context = { signal: budget.signal, budget, ...(maxPathBytes === undefined ? {} : { limits: { maxPathBytes } }) };
    expect(await compareDocument(left, left, context, { mode })).toMatchObject({ equal: true, mode, differences: [] });
    expect(await compareDocument(left, right, context, { mode })).toMatchObject({
      equal: false, mode, differences: [{ kind: "change", part: "/word/document.xml" }]
    });
    expect(Number.isSafeInteger(budget.usage.work)).toBe(true);
    work.push(budget.usage.work);
  }
  expect(new Set(work).size).toBe(1);
  expect([left, right]).toEqual(originals);
});

it("enforces exact host and invocation work budgets and cumulative safe-integer capacity", async () => {
  const input = await textFixture(paragraph("Budget"));
  const baseline = new DocumentBudget();
  await compareDocument(input, input, { signal: baseline.signal, budget: baseline });
  const work = baseline.usage.work;
  for (const capacity of [work, work - 1]) {
    for (const invocation of [false, true]) {
      const budget = new DocumentBudget(invocation ? {} : { work: capacity });
      const comparison = compareDocument(input, input, { signal: budget.signal, budget },
        invocation ? { limit: [{ name: "work", value: capacity }] } : {});
      if (capacity === work) await expect(comparison).resolves.toMatchObject({ equal: true });
      else await expect(comparison).rejects.toMatchObject({ code: "limit-exceeded" });
      expect(budget.usage.work).toBeLessThanOrEqual(capacity);
    }
    const budget = new DocumentBudget();
    budget.charge("work", Number.MAX_SAFE_INTEGER - capacity);
    const comparison = compareDocument(input, input, { signal: budget.signal, budget });
    if (capacity === work) {
      await expect(comparison).resolves.toMatchObject({ equal: true });
      expect(budget.usage.work).toBe(Number.MAX_SAFE_INTEGER);
    } else await expect(comparison).rejects.toMatchObject({ code: "limit-exceeded" });
    expect(Number.isSafeInteger(budget.usage.work)).toBe(true);
  }
  await expect(compareDocument(input, input, { signal: baseline.signal, limits: { maxPathBytes: 2 } }))
    .rejects.toMatchObject({ code: "limit-exceeded" });
});

it("rejects infinite measured work and preserves cancellation before and during comparison", async () => {
  expect(() => new DocumentBudget().charge("work", Infinity)).toThrow("Expected a nonnegative safe resource count");
  const input = await textFixture(paragraph("Cancel"));
  for (const preAborted of [false, true]) {
    const controller = new AbortController();
    const turn = vi.fn(async () => { controller.abort(); });
    const budget = new DocumentBudget({}, controller.signal, turn);
    if (preAborted) controller.abort();
    await expect(compareDocument(input, input, { signal: controller.signal, budget })).rejects.toMatchObject({ code: "cancelled" });
    expect(turn).toHaveBeenCalledTimes(preAborted ? 0 : 1);
  }
});
