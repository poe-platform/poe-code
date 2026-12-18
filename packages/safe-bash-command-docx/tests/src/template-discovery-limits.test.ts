import { expect, it, vi } from "vitest";
import { DocumentBudget } from "safe-bash-docx-engine/budget";
import { ResourceLimitError } from "safe-bash-docx-engine/archive";
import { createDocxCommandEngine } from "../../src/command.js";

it.each([
  ["help", "template", "apply"],
  ["capabilities"],
  ["capabilities", "--json"],
  ["capabilities", "--limit", "templateRepeatDepth=2", "--limit", "templateRepeatItems=3", "--json"]
])("describes configurable template limits through %j", async (...args) => {
  const execute = vi.fn(), readSource = vi.fn(), stdin = vi.fn();
  const stdout = vi.fn(), stderr = vi.fn();
  const result = await createDocxCommandEngine({ execute, readSource }).execute({
    args: args.map(word => new TextEncoder().encode(word)),
    signal: new AbortController().signal,
    stdin: { [Symbol.asyncIterator]: stdin }, stdout: { write: stdout }, stderr: { write: stderr }
  });
  expect(result.exitCode).toBe(0);
  const output = new TextDecoder().decode(stdout.mock.calls[0]![0]);
  const data = args.includes("--json") ? JSON.parse(output).data : undefined;
  const policy = data
    ? data.features.find((feature: { id: string }) => feature.id === "F47").subsets[0].reason
    : output;
  expect(policy).toContain("templateRepeatDepth");
  expect(policy).toContain("templateRepeatItems");
  expect(policy).toContain("unlimited unless explicitly configured");
  expect(policy).not.toContain("four repeat levels");
  expect(policy).not.toContain("1,000");
  expect(policy).not.toContain("1000");
  if (data) expect(data.limits).toEqual(args.includes("--limit") ? [
    { name: "templateRepeatDepth", ceiling: 2 },
    { name: "templateRepeatItems", ceiling: 3 }
  ] : []);
  expect(execute).not.toHaveBeenCalled();
  expect(readSource).not.toHaveBeenCalled();
  expect(stdin).not.toHaveBeenCalled();
  expect(stderr).not.toHaveBeenCalled();
});

it.each([
  ["templateRepeatDepth", 2, 5],
  ["templateRepeatItems", 3, 1001]
] as const)("enforces only the configured %s ceiling", (name, ceiling, beyondOldClaim) => {
  const defaults = new DocumentBudget();
  expect(defaults.limits[name]).toBe(Infinity);
  expect(() => defaults.check(name, beyondOldClaim)).not.toThrow();
  const bounded = defaults.lower({ [name]: ceiling });
  expect(() => bounded.check(name, ceiling)).not.toThrow();
  expect(() => bounded.check(name, ceiling + 1)).toThrow(ResourceLimitError);
});
