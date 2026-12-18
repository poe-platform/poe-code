import { afterEach, expect, it, vi } from "vitest";
import { DocumentBudget } from "safe-bash-docx-engine/budget";
import { CancellationError, ResourceLimitError } from "safe-bash-docx-engine/archive";
import { docxOperationSchemas } from "safe-bash-docx-engine/operation-schema";
import { createDocxCommandEngine, parseDocxArguments } from "../../src/command.js";

const encode = (words: string[]) => words.map(word => new TextEncoder().encode(word));
afterEach(() => vi.restoreAllMocks());

it.each([32, 64])("bounds prefix copying for %i small unknown arguments before acquiring inputs", async count => {
  const args = encode(Array.from({ length: count }, () => "x"));
  const slice = Array.prototype.slice;
  let copied = 0;
  vi.spyOn(Array.prototype, "slice").mockImplementation(function (this: unknown[], start, end) {
    const result = slice.call(this, start, end);
    if (this[0] === "x") copied += result.length;
    return result;
  });
  const execute = vi.fn(), readSource = vi.fn(), stdin = vi.fn();
  const result = await createDocxCommandEngine({ execute, readSource }).execute({
    args, signal: new AbortController().signal,
    stdin: { [Symbol.asyncIterator]: stdin }, stdout: { write: vi.fn() }, stderr: { write: vi.fn() }
  });
  expect(result.exitCode).toBe(2);
  expect(execute).not.toHaveBeenCalled();
  expect(readSource).not.toHaveBeenCalled();
  expect(stdin).not.toHaveBeenCalled();
  expect(copied).toBeLessThanOrEqual(count);
});

it.each([32, 64])("charges validation before examining %i argument entries", count => {
  const args = encode(Array.from({ length: count }, () => "x"));
  const descriptors = vi.spyOn(Object, "getOwnPropertyDescriptors");
  const decode = vi.spyOn(TextDecoder.prototype, "decode");
  expect(() => parseDocxArguments(args, new DocumentBudget({ work: 1 }))).toThrow(ResourceLimitError);
  expect(descriptors).not.toHaveBeenCalledWith(args);
  expect(decode).not.toHaveBeenCalled();
});

it("charges argument bytes before decoding", () => {
  const args = encode(["x".repeat(64)]);
  const decode = vi.spyOn(TextDecoder.prototype, "decode");
  expect(() => parseDocxArguments(args, new DocumentBudget({ work: 32 }))).toThrow(ResourceLimitError);
  expect(decode).not.toHaveBeenCalled();
});

it("retains linear work accounting and unlimited defaults", () => {
  const costs = [32, 64].map(count => {
    const budget = new DocumentBudget();
    expect(budget.limits.work).toBe(Infinity);
    expect(() => parseDocxArguments(encode(Array.from({ length: count }, () => "x")), budget))
      .toThrow("Unknown document command path");
    return budget.usage.work;
  });
  expect(costs[0]).toBeGreaterThan(0);
  expect(costs[1]).toBe(2 * costs[0]!);
});

it("checks pre-abort before validating arguments, including empty argv", () => {
  const signal = AbortSignal.abort();
  const descriptors = vi.spyOn(Object, "getOwnPropertyDescriptors");
  for (const args of [[], encode(["inspect", "input"])]) {
    expect(() => parseDocxArguments(args, new DocumentBudget({}, signal))).toThrow(CancellationError);
    expect(descriptors).not.toHaveBeenCalledWith(args);
  }
});

it("preserves every direct path and command group", () => {
  const groups = new Set<string>();
  for (const [id, declaration] of Object.entries(docxOperationSchemas)) {
    if (declaration.transport === "typed-batch") continue;
    const words = id.split(".");
    const invocation = parseDocxArguments(encode([...words, ...(declaration.discovery ? [] : ["--help"])]));
    expect(invocation.operation).toBe(declaration.discovery ? id : "help");
    if (!declaration.discovery) expect(invocation.options.operation).toBe(id);
    for (let length = 1; length < words.length; length++) groups.add(words.slice(0, length).join("."));
  }
  for (const group of groups) {
    expect(parseDocxArguments(encode([...group.split("."), "--help"]))).toMatchObject({
      operation: "help", options: { operation: group === "text" ? "text.get" : group }
    });
  }
});

it("preserves the text alias, input arity, and option terminators", () => {
  expect(parseDocxArguments(encode(["text", "input"]))).toMatchObject({ operation: "text.get", inputs: ["input"] });
  expect(parseDocxArguments(encode(["text", "get", "--", "--help"])))
    .toMatchObject({ operation: "text.get", inputs: ["--help"] });
  for (const words of [
    ["text", "get", "input", "extra"], ["text", "input", "extra"],
    ["images", "--", "--help"], ["images", "unknown", "--help"], ["text.get", "input"]
  ]) expect(() => parseDocxArguments(encode(words))).toThrow();
});
