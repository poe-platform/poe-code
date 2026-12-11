import { expect, it, vi } from "vitest";
import { createDocxCommandEngine, parseDocxArguments } from "../../src/command.js";
import { getDocxDiscovery, type DocxHelpData } from "../../src/discovery.js";

const discover = (...words: string[]) => getDocxDiscovery(parseDocxArguments(words.map(word => new TextEncoder().encode(word))))!;

it.each([
  ["tables"], ["tables", "rows"], ["tables", "columns"], ["notes"],
  ["styles", "latent", "defaults"]
])("lists only the registered children of %j with their descriptions", (...group) => {
  const root = discover("help").data as DocxHelpData;
  const expected = root.paths.filter(item => group.every((word, index) => item.path[index] === word));
  expect(expected.length).toBeGreaterThan(1);
  for (const words of [["help", ...group], [...group, "--help"], [...group, "-h"], ["--help", ...group], ["-h", ...group]]) {
    const result = discover(...words);
    expect(result.data).toEqual({ name: "docx", paths: expected });
    for (const item of expected) {
      expect(result.human).toContain(item.usage);
      expect(result.human.split("\n").map(line => line.trim()).join(" ")).toContain(item.description);
    }
    expect(result.human).not.toContain("docx images list");
  }
});

it.each([["help", "tables"], ["tables", "--help"], ["tables", "rows", "-h"], ["help", "notes"]])(
  "returns existing JSON help without acquiring input or dispatching: %j", async (...words) => {
    const execute = vi.fn(async () => ({ exitCode: 1 }));
    const readSource = vi.fn(async () => { throw new Error("unexpected file access"); });
    const next = vi.fn(async () => { throw new Error("unexpected stdin access"); });
    let stdout = "";
    let stderr = "";
    const result = await createDocxCommandEngine({ execute, readSource }).execute({
      args: [...words, "--json"].map(word => new TextEncoder().encode(word)),
      stdin: { [Symbol.asyncIterator]: () => ({ next }) },
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      signal: new AbortController().signal
    });
    expect(result.exitCode, stderr).toBe(0);
    expect(stderr).toBe("");
    expect(JSON.parse(stdout)).toEqual({ version: 1, operation: "help", ok: true,
      data: discover(...words).data, warnings: [], errors: [], affected: 0, locations: [] });
    expect(execute).not.toHaveBeenCalled();
    expect(readSource).not.toHaveBeenCalled();
    expect(next).not.toHaveBeenCalled();
  }
);

it("preserves exact leaf details and the text alias", () => {
  const split = discover("help", "tables", "split");
  expect(discover("tables", "split", "--help")).toEqual(split);
  expect(split.human).toContain("--distribute");
  expect(split.human).toContain("--rows");
  expect(split.human).toContain("--cols");
  expect(discover("help", "text")).toEqual(discover("help", "text", "get"));
  expect(discover("text", "-h")).toEqual(discover("help", "text", "get"));
});

it.each([
  ["help", "nonexistent"], ["help", "table"], ["help", "tables", "row"],
  ["help", "tables.rows"], ["help", "model"], ["tables"],
  ["tables", "--help", "input.docx"], ["tables", "--help", "--unknown"],
  ["tables", "--help", "--help"], ["tables", "--help", "--json=true"],
  ["tables", "--help", "--json", "--json"], ["tables", "--", "--help"],
  ["tables", "--help", "--output", "out.docx"],
  ["help", "tables", "--operation", "notes.list"], ["schema", "tables"]
])("rejects invalid discovery arguments: %j", (...words) => {
  expect(() => discover(...words)).toThrow();
});

it("validates SDK group-help arguments before reading accessors or copying objects", () => {
  const invocation = { operation: "help", inputs: [], options: { operation: "tables" } };
  expect(getDocxDiscovery(invocation)).toEqual(discover("help", "tables"));
  expect(() => getDocxDiscovery({ ...invocation, options: Object.create(invocation.options) })).toThrow();
  const getter = vi.fn(() => "tables");
  const options = Object.defineProperty({}, "operation", { enumerable: true, get: getter });
  expect(() => getDocxDiscovery({ ...invocation, options })).toThrow();
  expect(getter).not.toHaveBeenCalled();
});
