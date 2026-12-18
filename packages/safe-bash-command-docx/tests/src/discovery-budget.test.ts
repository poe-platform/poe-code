import { afterEach, expect, it, vi } from "vitest";
import { DocumentBudget } from "safe-bash-docx-engine/budget";
import { CancellationError, ResourceLimitError } from "safe-bash-docx-engine/archive";
import { createDocxCommandEngine } from "../../src/command.js";
import { getDocxDiscovery } from "../../src/discovery.js";
import metadata from "../../package.json" with { type: "json" };

afterEach(() => vi.restoreAllMocks());

it.each(["version", "help", "schema", "capabilities"])(
  "%s rejects a tiny output budget before serializing or encoding",
  (operation) => {
    const stringify = vi.spyOn(JSON, "stringify");
    const encode = vi.spyOn(TextEncoder.prototype, "encode");
    expect(() => getDocxDiscovery({ operation, inputs: [], options: { json: true } },
      new DocumentBudget({ serializedOutput: 64, retainedBytes: 4096 }))).toThrow(ResourceLimitError);
    expect(stringify).not.toHaveBeenCalled();
    expect(encode).not.toHaveBeenCalled();
  }
);

it.each(["retainedBytes", "work"] as const)("rejects exhausted %s before serialization", (name) => {
  const stringify = vi.spyOn(JSON, "stringify");
  const encode = vi.spyOn(TextEncoder.prototype, "encode");
  expect(() => getDocxDiscovery({ operation: "version", inputs: [], options: { json: true } },
    new DocumentBudget({ [name]: 1 }))).toThrow(ResourceLimitError);
  expect(stringify).not.toHaveBeenCalled();
  expect(encode).not.toHaveBeenCalled();
});

it.each(["version", "help", "schema", "capabilities"])(
  "%s serializes and encodes only once without acquiring inputs",
  async (operation) => {
    const args = [operation, "--json"].map(word => new TextEncoder().encode(word));
    const data = getDocxDiscovery({ operation, inputs: [], options: { json: true } })!.data;
    const expected = JSON.stringify({ version: 1, operation, ok: true, data, warnings: [], errors: [], affected: 0, locations: [] }) + "\n";
    const bytes = new TextEncoder().encode(expected).length;
    let retainedBytes = 0;
    const charge = DocumentBudget.prototype.charge;
    vi.spyOn(DocumentBudget.prototype, "charge").mockImplementation(function (this: DocumentBudget, name, amount) {
      charge.call(this, name, amount);
      if (name === "retainedBytes") retainedBytes = this.usage.retainedBytes;
    });
    const originalStringify = JSON.stringify, originalEncode = TextEncoder.prototype.encode;
    const stringify = vi.spyOn(JSON, "stringify").mockImplementation(value => {
      expect(retainedBytes).toBeGreaterThanOrEqual(bytes * 5);
      return originalStringify(value);
    });
    const encode = vi.spyOn(TextEncoder.prototype, "encode").mockImplementation(function (this: TextEncoder, value) {
      expect(retainedBytes).toBeGreaterThanOrEqual(bytes * 5);
      return originalEncode.call(this, value);
    });
    const execute = vi.fn(), readSource = vi.fn(), stdout = vi.fn(), stderr = vi.fn();
    const stdin = vi.fn();
    const result = await createDocxCommandEngine({ execute, readSource }).execute({
      args, signal: new AbortController().signal,
      stdin: { [Symbol.asyncIterator]: stdin }, stdout: { write: stdout }, stderr: { write: stderr }
    });
    expect(result.exitCode).toBe(0);
    expect(stringify).toHaveBeenCalledTimes(1);
    expect(encode).toHaveBeenCalledTimes(1);
    expect(new TextDecoder().decode(stdout.mock.calls[0]![0])).toBe(expected);
    expect(execute).not.toHaveBeenCalled();
    expect(readSource).not.toHaveBeenCalled();
    expect(stdin).not.toHaveBeenCalled();
    expect(stderr).not.toHaveBeenCalled();
  }
);

it.each([false, true])("measures exact UTF-8 output with json=%s", (json) => {
  const originalVersion = metadata.version;
  metadata.version = "café 文 😀 \ud800";
  try {
    const invocation = { operation: "version", inputs: [], options: { json } };
    const discovery = getDocxDiscovery(invocation)!;
    const text = json ? JSON.stringify({ version: 1, operation: "version", ok: true,
      data: discovery.data, warnings: [], errors: [], affected: 0, locations: [] }) + "\n" : discovery.human;
    const bytes = new TextEncoder().encode(text).length;
    expect(bytes).toBeGreaterThan(text.length);
    const budget = new DocumentBudget({ serializedOutput: bytes });
    expect(getDocxDiscovery(invocation, budget)!.data).toEqual(discovery.data);
    expect(() => getDocxDiscovery(invocation, new DocumentBudget({ serializedOutput: bytes - 1 })))
      .toThrow(ResourceLimitError);
    expect(() => getDocxDiscovery(invocation, new DocumentBudget({ retainedBytes: budget.usage.retainedBytes })))
      .not.toThrow();
    expect(() => getDocxDiscovery(invocation, new DocumentBudget({ retainedBytes: budget.usage.retainedBytes - 1 })))
      .toThrow(ResourceLimitError);
  } finally {
    metadata.version = originalVersion;
  }
});

it.each(["help", "capabilities"])("bounds human %s output before joining lines", (operation) => {
  const join = Array.prototype.join;
  const joins: number[] = [];
  vi.spyOn(Array.prototype, "join").mockImplementation(function (this: unknown[], separator) {
    const text = join.call(this, separator);
    if (separator === "\n") joins.push(text.length);
    return text;
  });
  expect(() => getDocxDiscovery({ operation, inputs: [], options: {} },
    new DocumentBudget({ serializedOutput: 64 }))).toThrow(ResourceLimitError);
  expect(joins.every(length => length <= 64)).toBe(true);
});

it("honors cancellation during preflight before serialization", () => {
  const controller = new AbortController();
  const charge = DocumentBudget.prototype.charge;
  vi.spyOn(DocumentBudget.prototype, "charge").mockImplementation(function (this: DocumentBudget, name, amount) {
    if (name === "work") controller.abort();
    return charge.call(this, name, amount);
  });
  const stringify = vi.spyOn(JSON, "stringify");
  const encode = vi.spyOn(TextEncoder.prototype, "encode");
  expect(() => getDocxDiscovery({ operation: "capabilities", inputs: [], options: { json: true } },
    new DocumentBudget({}, controller.signal))).toThrow(CancellationError);
  expect(stringify).not.toHaveBeenCalled();
  expect(encode).not.toHaveBeenCalled();
});
