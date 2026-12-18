import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { findMatches, parseCode, applyEdits } from "@poe-code/ts-ast";
import { afterEach, expect, it, vi } from "vitest";
import { replacement } from "./fixes.js";
import { run } from "./test-support.js";

vi.mock("@poe-code/ts-ast", async importOriginal => {
  const engine = await importOriginal<typeof import("@poe-code/ts-ast")>();
  return { ...engine, applyEdits: vi.fn(engine.applyEdits) };
});
afterEach(() => { vi.restoreAllMocks(); vi.mocked(applyEdits).mockClear(); });

it.each([[], ["--json=stream"], ["--json=compact"], ["--json=pretty"], ["-U"]])(
  "rejects repeated capture expansion before joining, serializing or encoding it (%j)",
  async (...format) => {
    const capture = "a".repeat(32);
    const expanded = capture.repeat(32);
    const join = vi.spyOn(Array.prototype, "join");
    const stringify = vi.spyOn(JSON, "stringify");
    const encode = vi.spyOn(TextEncoder.prototype, "encode");
    const source = `f(${capture})`;
    const result = await run(["-p", "f($A)", "-r", "$A".repeat(32), ...format, "a.ts"],
      { "/a.ts": source }, "", { maxOutputBytes: 64 });
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain("output byte limit exceeded");
    expect(join.mock.results.some(result => result.value === expanded)).toBe(false);
    expect(stringify.mock.calls.some(([value]) => value && typeof value === "object" && "replacement" in value)).toBe(false);
    expect(encode.mock.calls.some(([value]) => value?.includes(expanded))).toBe(false);
    expect(new TextDecoder().decode(await readFuseFile(result.fs, "/a.ts"))).toBe(source);
  }
);

it("measures oversized UTF-8 captures without allocating encoded bytes", () => {
  const capture = "é".repeat(32);
  const match = findMatches(parseCode(`f(${capture})`, "TypeScript"), "f($A)")[0]!;
  const encode = vi.spyOn(TextEncoder.prototype, "encode");
  expect(() => replacement("$A", match, {}, true, 63)).toThrow("output byte limit exceeded");
  expect(encode).not.toHaveBeenCalled();
});

it("accepts an exactly fitting multibyte expansion with repeated placeholders", () => {
  const match = findMatches(parseCode('f("é😀")', "TypeScript"), "f($A)")[0]!;
  expect(replacement("$A$A", match, {}, true, 16)).toBe('"é😀""é😀"');
  expect(() => replacement("$A$A", match, {}, true, 15)).toThrow("output byte limit exceeded");
});

it("rejects a combined preview before applying individually fitting rewrites", async () => {
  const source = "f(a);f(b);";
  const result = await run(["-p", "f($A)", "-r", "$A".repeat(32), "a.ts"],
    { "/a.ts": source }, "", { maxOutputBytes: 80 });
  expect(result.exitCode).toBe(2);
  expect(result.stderr).toContain("output byte limit exceeded");
  expect(applyEdits).not.toHaveBeenCalled();
  expect(new TextDecoder().decode(await readFuseFile(result.fs, "/a.ts"))).toBe(source);
});

it.each([[], ["--json=stream"], ["--json=compact"], ["--json=pretty"]])(
  "checks the remaining update budget before constructing the file (%j)", async (...format) => {
    const source = 'f("é😀");f(b);';
    const args = ["-p", "f($A)", "-r", "$A$A", ...format, "-U", "a.ts"];
    const files = { "/a.ts": source };
    const accepted = await run(args, files);
    expect(accepted.exitCode).toBe(0);
    const updated = await readFuseFile(accepted.fs, "/a.ts");
    const budget = new TextEncoder().encode(accepted.stdout).length + updated.length;
    const exact = await run(args, files, "", { maxOutputBytes: budget });
    expect(exact.exitCode).toBe(0);
    expect(exact.stdout).toBe(accepted.stdout);
    expect(await readFuseFile(exact.fs, "/a.ts")).toEqual(updated);
    vi.mocked(applyEdits).mockClear();
    const rejected = await run(args, files, "", { maxOutputBytes: budget - 1 });
    expect(rejected.exitCode).toBe(2);
    expect(rejected.stderr).toContain("output byte limit exceeded");
    expect(applyEdits).not.toHaveBeenCalled();
    expect(new TextDecoder().decode(await readFuseFile(rejected.fs, "/a.ts"))).toBe(source);
  }
);

it("bounds repeated captures in scan messages before serializing them", async () => {
  const stringify = vi.spyOn(JSON, "stringify");
  const result = await run(["scan", "--stdin", "--json=stream", "--inline-rules",
    `id: call\nlanguage: TypeScript\nrule: {pattern: 'f($A)'}\nmessage: '${"$A".repeat(32)}'`],
  {}, `f(${"a".repeat(32)})`, { maxOutputBytes: 64 });
  expect(result.exitCode).toBe(2);
  expect(result.stderr).toContain("output byte limit exceeded");
  expect(stringify.mock.calls.some(([value]) => value && typeof value === "object" && "message" in value)).toBe(false);
});

it("bounds retained replacements across matches before joining the next expansion", async () => {
  const join = vi.spyOn(Array.prototype, "join");
  const result = await run(["-p", "f($A)", "-r", "$A".repeat(64), "a.ts"],
    { "/a.ts": "f(a);f(b);f(c);" }, "", { maxOutputBytes: 150 });
  expect(result.exitCode).toBe(2);
  expect(result.stderr).toContain("output byte limit exceeded");
  expect(join.mock.results.some(result => result.value === "c".repeat(64))).toBe(false);
  expect(applyEdits).not.toHaveBeenCalled();
});
