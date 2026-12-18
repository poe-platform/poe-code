import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { run } from "./test-support.js";

const corpus = JSON.parse(readFileSync(new URL("../fixtures/native-context.json", import.meta.url), "utf8")) as {
  version: string;
  cases: { name: string; source: string; args: string[]; matches: { text: string; range: unknown; lines: string }[] }[];
};
const args = ["--stdin", "-l", "ts", "-p", "f($X)"];

describe(`${corpus.version} JSON context`, () => {
  for (const format of ["pretty", "compact", "stream"]) {
    it.each(corpus.cases)(`${format}: $name`, async fixture => {
      const result = await run([...args, `--json=${format}`, ...fixture.args], {}, fixture.source);
      expect(result.exitCode).toBe(0);
      expect(result.stderr).toBe("");
      const rows = format === "stream"
        ? result.stdout.trim().split("\n").map(line => JSON.parse(line))
        : JSON.parse(result.stdout);
      // This fixture covers context and unchanged match positions, not the other JSON fields.
      expect(rows.map(({ text, range, lines }: { text: string; range: unknown; lines: string }) => ({ text, range, lines })))
        .toEqual(fixture.matches);
    });
  }
});

it("uses the same context for the sg alias", async () => {
  const fixture = corpus.cases[0]!;
  const result = await run([...args, "--json=compact", ...fixture.args], {}, fixture.source, {}, { command: "sg" });
  expect(result.exitCode).toBe(0);
  expect(JSON.parse(result.stdout)[0].lines).toBe(fixture.matches[0]!.lines);
});

it("rejects over-budget UTF-8 context before joining or serializing it", async () => {
  const before = "// " + "😀".repeat(200);
  const source = `${before}\nf(a);\n// after\n`;
  const withoutContext = await run([...args, "--json=stream"], {}, source, { maxOutputBytes: 700 });
  expect(withoutContext.exitCode).toBe(0);
  const join = vi.spyOn(Array.prototype, "join");
  const stringify = vi.spyOn(JSON, "stringify");
  try {
    const result = await run([...args, "--json=stream", "-C", "1"], {}, source, { maxOutputBytes: 700 });
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain("output byte limit exceeded");
    expect(result.stdout).toBe("");
    expect(join.mock.contexts.some(lines => Array.isArray(lines) && lines.includes(before))).toBe(false);
    expect(stringify.mock.calls.some(([value]) => value && typeof value === "object" && "lines" in value)).toBe(false);
  } finally {
    join.mockRestore();
    stringify.mockRestore();
  }
});

it("charges context against the remaining output budget across matches", async () => {
  const source = "// before\nf(a);\n// middle\nf(b);\n// after\n";
  const command = [...args, "--json=stream", "-C", "1"];
  const accepted = await run(command, {}, source);
  expect(accepted.exitCode).toBe(0);
  const bytes = new TextEncoder().encode(accepted.stdout).length;
  expect((await run(command, {}, source, { maxOutputBytes: bytes })).stdout).toBe(accepted.stdout);
  const rejected = await run(command, {}, source, { maxOutputBytes: bytes - 1 });
  expect(rejected.exitCode).toBe(2);
  expect(rejected.stderr).toContain("output byte limit exceeded");
  expect(rejected.stdout).toBe(accepted.stdout.split("\n")[0] + "\n");
});

it("keeps scan JSON context unchanged, as in upstream", async () => {
  const result = await run([
    "scan", "--stdin", "--json=compact", "-C", "1", "--inline-rules",
    "id: call\nlanguage: TypeScript\nrule:\n  pattern: f($X)\n"
  ], {}, corpus.cases[0]!.source);
  expect(result.exitCode).toBe(0);
  expect(result.stderr).toBe("");
  expect(JSON.parse(result.stdout)[0].lines).toBe("f(a);");
});
