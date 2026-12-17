import { beforeEach, expect, it, vi } from "vitest";
import { parseCode } from "@poe-code/ts-ast";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { yieldTurn } from "safe-bash-contracts/yield";
import { run } from "./test-support.js";

vi.mock("@poe-code/ts-ast", { spy: true });
vi.mock("safe-bash-contracts/yield", { spy: true });
beforeEach(() => vi.clearAllMocks());

const source = "function example(value) { const result = value.trim(); console.log(result); return result; }";
const rules = ["console.log($A)", "value.trim()", "return $A", "const result = $A"].map((pattern, i) => ({
  id: `rule-${i}`, language: "TypeScript", severity: "warning", rule: { pattern }
}));

it.each(["TypeScript", "JavaScript"])("parses %s input once for four rules and preserves single-rule output", async language => {
  const scanRules = rules.map(rule => ({ ...rule, language }));
  const combined = await run(["scan", "--inline-rules", JSON.stringify(scanRules), "--stdin", "--json=compact"], {}, source);
  expect(combined).toMatchObject({ exitCode: 0, stderr: "" });
  expect(vi.mocked(parseCode).mock.calls.filter(([text]) => text === source)).toHaveLength(1);
  expect(yieldTurn).toHaveBeenCalledTimes(4);
  const expected = [];
  for (const rule of scanRules) {
    vi.clearAllMocks();
    const single = await run(["scan", "--inline-rules", JSON.stringify(rule), "--stdin", "--json=compact"], {}, source);
    expect(single).toMatchObject({ exitCode: 0, stderr: "" });
    expect(vi.mocked(parseCode).mock.calls.filter(([text]) => text === source)).toHaveLength(1);
    expected.push(...JSON.parse(single.stdout));
  }
  expect(expected).toHaveLength(4);
  expect(JSON.parse(combined.stdout)).toEqual(expected);
});

it("reparses on each stdin language change, including returning to an earlier language", async () => {
  const scanRules = ["TypeScript", "TS", "JavaScript", "JS", "TypeScript"].map((language, i) => ({
    ...rules[0], id: `rule-${i}`, language
  }));
  const result = await run(["scan", "--inline-rules", JSON.stringify(scanRules), "--stdin", "--json=compact"], {}, source);
  expect(result).toMatchObject({ exitCode: 0, stderr: "" });
  expect(JSON.parse(result.stdout).map((row: { ruleId: string }) => row.ruleId)).toEqual(scanRules.map(rule => rule.id));
  expect(vi.mocked(parseCode).mock.calls.filter(([text]) => text === source).map(([, language]) => language))
    .toEqual(["typescript", "javascript", "typescript"]);
});

it("keeps trees local to each file and invocation, even with identical input", async () => {
  const args = ["scan", "--inline-rules", JSON.stringify(rules), "--json=compact"];
  for (let invocation = 0; invocation < 2; invocation++) {
    const result = await run(args, { "/a.ts": source, "/b.ts": source });
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    expect(JSON.parse(result.stdout).map((row: { file: string }) => row.file))
      .toEqual([...Array(4).fill("a.ts"), ...Array(4).fill("b.ts")]);
  }
  expect(vi.mocked(parseCode).mock.calls.filter(([text]) => text === source)).toHaveLength(4);
});

it.each([false, true])("preserves original-source transformations and edit ordering with overlap=%s", async overlap => {
  const first = { id: "first", language: "TS", severity: "error", rule: { pattern: "f($X)" },
    transform: { UPPER: { convert: { source: "$X", toCase: "upperCase" } } }, fix: "g($UPPER)" };
  const second = { id: "second", language: "TS", severity: "error",
    rule: { pattern: overlap ? "f($X)" : "h($X)" }, fix: "j($X)" };
  const result = await run(["scan", "--inline-rules", JSON.stringify([first, second]), "--json=stream", "-U", "a.ts"],
    { "/a.ts": "f(a); h(b);" });
  const rows = result.stdout.trim().split("\n").map(line => JSON.parse(line));
  expect(rows.map(row => [row.ruleId, row.replacement])).toEqual([["first", "g(A)"], ["second", overlap ? "j(a)" : "j(b)"]]);
  expect(rows[0].metaVariables.transformed).toEqual({ UPPER: "A" });
  expect(result.exitCode).toBe(overlap ? 2 : 0);
  expect(new TextDecoder().decode(await readFuseFile(result.fs, "/a.ts")))
    .toBe(overlap ? "f(a); h(b);" : "g(A); j(b);");
  if (overlap) expect(result.stderr).toContain("overlap");
  else expect(result.stderr).toBe("");
});

it("retains partial output and leaves files untouched when a later rule exceeds the match limit", async () => {
  const result = await run(["scan", "--inline-rules", JSON.stringify(rules), "--json=stream", "-U", "a.ts"],
    { "/a.ts": source }, "", { maxMatches: 1 });
  expect(result.exitCode).toBe(2);
  expect(result.stderr).toContain("match limit exceeded");
  expect(JSON.parse(result.stdout)).toMatchObject({ ruleId: "rule-0", text: "console.log(result)" });
  expect(new TextDecoder().decode(await readFuseFile(result.fs, "/a.ts"))).toBe(source);
});

it("honors cancellation between rules and retains the completed rule's output", async () => {
  const controller = new AbortController();
  const reason = new Error("stop after first rule");
  let output = "";
  await expect(run(["scan", "--inline-rules", JSON.stringify(rules), "--stdin", "--json=stream"], {}, source, {}, {
    signal: controller.signal,
    stdout: { async write(bytes) { output += new TextDecoder().decode(bytes); controller.abort(reason); } }
  })).rejects.toBe(reason);
  expect(JSON.parse(output)).toMatchObject({ ruleId: "rule-0" });
  expect(vi.mocked(parseCode).mock.calls.filter(([text]) => text === source)).toHaveLength(1);
});
