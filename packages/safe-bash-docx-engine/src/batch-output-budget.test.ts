import { expect, it, vi } from "vitest";
import { executeDocumentBatch, type DocumentBatchData } from "./batch.js";
import { DocumentBudget } from "./budget.js";
import { paragraph, textContext, textFixture } from "../tests/fixtures/text.js";

const batchContext = { ...textContext, encoding: { order: "input" as const, compression: "store" as const } };
const content = 'Quotes " and \\ with 海🌊';
const read = { operation: "text.get", arguments: {} };
const select = { operation: "paragraphs.get", arguments: { paragraph: 1 }, resultHandle: "paragraph" };
const modelRead = { operation: "model.text.paragraph.Paragraph.text.get", receiver: { resultHandle: "paragraph" }, arguments: {} };
const batches = [
  { name: "utility", operations: [read, read, read] },
  { name: "model", operations: [select, modelRead, modelRead, modelRead] }
];

function envelope(data: DocumentBatchData) {
  return { version: 1, operation: "batch", ok: true, data, warnings: [], errors: [],
    affected: data.results.reduce((sum, result) => sum + result.affected, 0), locations: [] };
}

for (const { name, operations } of batches) {
  it(`${name} batch bounds accumulated results without serializing the collection`, async () => {
    const input = await textFixture(paragraph(content));
    const batch = { version: 1, operations };
    const data = await executeDocumentBatch(input, batch, {}, batchContext);
    const capacity = new TextEncoder().encode(JSON.stringify(data.results)).length - 1;
    expect(data.results.every(result => new TextEncoder().encode(JSON.stringify(result)).length < capacity)).toBe(true);
    const stringify = JSON.stringify;
    let collections = 0;
    const spy = vi.spyOn(JSON, "stringify").mockImplementation((value, ...args) => {
      if (Array.isArray(value) && value.some(item => item?.ok === true)) collections++;
      return stringify(value, ...args);
    });
    try {
      await expect(executeDocumentBatch(input, batch, {}, { ...batchContext, budget: new DocumentBudget({ serializedOutput: capacity }) }))
        .rejects.toMatchObject({ code: "limit-exceeded", operationIndex: operations.length - 1 });
      expect(collections).toBe(0);
    } finally { spy.mockRestore(); }
  });

  it(`${name} batch counts escaped UTF-8 and the final newline at the exact envelope limit`, async () => {
    const input = await textFixture(paragraph(content));
    const batch = { version: 1, operations };
    const data = await executeDocumentBatch(input, batch, {}, batchContext);
    const capacity = new TextEncoder().encode(JSON.stringify(envelope(data)) + "\n").length;
    const stringify = JSON.stringify;
    let envelopes = 0;
    const spy = vi.spyOn(JSON, "stringify").mockImplementation((value, ...args) => {
      if (value?.operation === "batch" && value.ok === true) envelopes++;
      return stringify(value, ...args);
    });
    try {
      await expect(executeDocumentBatch(input, batch, {}, { ...batchContext, budget: new DocumentBudget({ serializedOutput: capacity }) })).resolves.toEqual(data);
      await expect(executeDocumentBatch(input, batch, {}, { ...batchContext, budget: new DocumentBudget({ serializedOutput: capacity - 1 }) }))
        .rejects.toMatchObject({ code: "limit-exceeded" });
      expect(envelopes).toBe(0);
    } finally { spy.mockRestore(); }
  });

  it(`${name} batch discards staged edits when only the publication envelope exceeds the limit`, async () => {
    const input = await textFixture(paragraph(content)), original = input.slice();
    const edit = name === "utility"
      ? { operation: "text.replace", arguments: { find: "Quotes", with: "Edited", all: true } }
      : { operation: "model.text.paragraph.Paragraph.text.set", receiver: { resultHandle: "paragraph" }, arguments: { value: "Edited" } };
    const batch = { version: 1, operations: name === "utility" ? [edit, ...operations] : [select, edit, modelRead, modelRead] };
    const write = vi.fn(async (_bytes: Uint8Array) => {});
    const context = { ...batchContext, stdout: { write } };
    const data = await executeDocumentBatch(input, batch, { output: "-" }, context);
    const prospective = { ...data, publication: { ...data.publication!, output: { path: null, bytes: textContext.limits.maxArchiveBytes, sha256: "0".repeat(64) } } };
    const capacity = new TextEncoder().encode(JSON.stringify(envelope(prospective)) + "\n").length;
    write.mockClear();
    await expect(executeDocumentBatch(input, batch, { output: "-" }, { ...context, budget: new DocumentBudget({ serializedOutput: capacity - 1 }) }))
      .rejects.toMatchObject({ code: "limit-exceeded" });
    expect(write).not.toHaveBeenCalled();
    expect(input).toEqual(original);
    await expect(executeDocumentBatch(input, batch, { output: "-" }, { ...context, budget: new DocumentBudget({ serializedOutput: capacity }) })).resolves.toEqual(data);
    expect(write).toHaveBeenCalledTimes(1);
  });
}
