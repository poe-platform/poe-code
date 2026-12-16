import { expect, it, vi } from "vitest";
import { Volume } from "memfs";
import { executeDocumentBatch } from "./batch.js";
import { Document } from "./document-model.js";
import { DocumentBudget } from "./budget.js";
import { paragraph, textContext, textFixture } from "../tests/fixtures/text.js";

const operations = [
  { id: "replace", operation: "text.replace", arguments: { find: "First", with: "Second", all: true } },
  { operation: "paragraphs.get", arguments: { paragraph: 1 }, resultHandle: "paragraph" },
  { operation: "model.text.paragraph.Paragraph.text.get", receiver: { resultHandle: "paragraph" }, arguments: {} },
  { operation: "model.text.paragraph.Paragraph.text.set", receiver: { resultHandle: "paragraph" }, arguments: { value: "Third" } },
  { id: "read", operation: "text.get", arguments: {} },
  { id: "replace-again", operation: "text.replace", arguments: { find: "Third", with: "Final", all: true } },
  { operation: "model.document.Document.paragraphs.get", receiver: { resultHandle: "document" }, arguments: {}, resultHandle: "current" },
  { operation: "model.text.paragraph.Paragraph.text.get", receiver: { resultHandle: "current", index: 0 }, arguments: {} }
];

function capture() {
  const memory = Volume.fromJSON({ "/output": "" });
  const write = vi.fn(async (bytes: Uint8Array) => { memory.appendFileSync("/output", bytes); });
  return { memory, write, context: { ...textContext, encoding: { order: "input" as const, compression: "store" as const }, stdout: { write } } };
}

it.each([false, true])("mixes utility and model operations in order with one publication; strict=%s", async strict => {
  const input = await textFixture(paragraph("First"), {}, strict), original = input.slice(), sink = capture();
  const budget = new DocumentBudget({}, textContext.signal);
  const result = await executeDocumentBatch(input, { version: 1, operations }, { output: "-" }, { ...sink.context, budget });
  expect(result.results[0]).toMatchObject({ id: "replace", affected: 1 });
  expect(result.results[2]?.data).toBe("Second");
  expect(result.results[4]?.data).toMatchObject({ text: "Third" });
  expect(result.results[7]?.data).toBe("Final");
  expect(result.publication).toMatchObject({ changed: true, dryRun: false, changes: [
    { kind: "replace", before: { value: { generation: 0 } }, after: { value: { generation: 1 } } },
    { kind: "set", before: { value: { generation: 1 } }, after: { value: { generation: 2 } } },
    { kind: "replace", before: { value: { generation: 2 } }, after: { value: { generation: 3 } } }
  ] });
  expect(budget.usage.batchOperations).toBe(operations.length);
  expect(sink.write).toHaveBeenCalledTimes(1);
  expect((await Document(new Uint8Array(sink.memory.readFileSync("/output") as Buffer), textContext)).paragraphs[0]?.text).toBe("Final");
  expect(input).toEqual(original);
});

it("discards mixed edits when a later utility selection fails", async () => {
  const sink = capture(), input = await textFixture(paragraph("First"));
  await expect(executeDocumentBatch(input, { version: 1, operations: [...operations,
    { id: "missing", operation: "paragraphs.get", arguments: { paragraph: 999 } }
  ] }, { output: "-" }, sink.context)).rejects.toMatchObject({ code: "missing-selection", operationIndex: operations.length, operationId: "missing" });
  expect(sink.write).not.toHaveBeenCalled();
  expect((await Document(input, textContext)).paragraphs[0]?.text).toBe("First");
});

it("keeps utility match limits cumulative across model operations", async () => {
  const sink = capture(), input = await textFixture(paragraph("First"));
  await expect(executeDocumentBatch(input, { version: 1, operations }, { output: "-", limit: [{ name: "matches", value: 1 }] }, sink.context))
    .rejects.toMatchObject({ code: "limit-exceeded" });
  expect(sink.write).not.toHaveBeenCalled();
});

it("retains model handles across utility edits to other parts", async () => {
  const sink = capture(), input = await textFixture(paragraph("First"));
  const result = await executeDocumentBatch(input, { version: 1, operations: [
    operations[1],
    { operation: "properties.set", arguments: { name: "title", value: "Report" } },
    operations[3],
    { operation: "properties.get", arguments: { name: "title" } },
    { operation: "text.get", arguments: {} }
  ] }, { output: "-" }, sink.context);
  expect(result.results[3]).toMatchObject({ affected: 0, data: { item: { name: "core:title" } } });
  expect(result.results[4]?.data).toMatchObject({ text: "Third" });
  expect(sink.write).toHaveBeenCalledTimes(1);
});

it("rejects detached child handles after a utility replaces their part", async () => {
  const sink = capture(), input = await textFixture(paragraph("First"));
  await expect(executeDocumentBatch(input, { version: 1, operations: [operations[1], operations[0], operations[3]] }, { output: "-" }, sink.context))
    .rejects.toMatchObject({ code: "stale-selection", operationIndex: 2 });
  expect(sink.write).not.toHaveBeenCalled();
});
