import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { parseCode } from "@poe-code/ts-ast";
import { beforeEach, expect, it, vi } from "vitest";
import { fixEdit, transformations } from "./fixes.js";
import { collectSuppressions } from "./suppressions.js";
import { run } from "./test-support.js";

vi.mock("@poe-code/ts-ast", { spy: true });
vi.mock("./fixes.js", { spy: true });
vi.mock("./suppressions.js", { spy: true });
beforeEach(() => vi.clearAllMocks());

const rule = { id: "log", language: "TS", severity: "error", rule: { pattern: "f($X)" }, fix: "g()" };
// Compact expectations from ast-grep 0.45.3 crates/config/src/combined.rs:
// test_ignore_node, test_ignore_node_same_line, test_ignore_multiline_node_same_line,
// test_ignore_node_block_comment, test_suppression_in_prose_does_not_suppress_matching_rule,
// and test_file_suppression. Recorded from upstream source, not native execution.
const cases = [
  { name: "preceding", source: "// ast-grep-ignore: log\nf(a);", matches: [] },
  { name: "trailing", source: "f(a); // ast-grep-ignore: log\nf(b);", matches: ["f(b)"] },
  { name: "multiline trailing", source: "f(\n  a\n); // ast-grep-ignore: log\nf(b);", matches: ["f(b)"] },
  { name: "block comment", source: "/* ast-grep-ignore: other, log */\nf(a);", matches: [] },
  { name: "different rule", source: "// ast-grep-ignore: other\nf(a);", matches: ["f(a)"] },
  { name: "prose", source: "// This mentions ast-grep-ignore: log as prose\nf(a);", matches: ["f(a)"] },
  { name: "Unicode prose", source: "// 注 ast-grep-ignore: log\nf(a);", matches: ["f(a)"] },
  { name: "string literal", source: 'const note = "ast-grep-ignore: log";\nf(a);', matches: ["f(a)"] },
  { name: "file", source: "// ast-grep-ignore: log\n\nf(a);\nf(b);", matches: [] },
  { name: "bare directive", source: "// ast-grep-ignore\nf(a);\nf(b);", matches: ["f(b)"] },
  { name: "only next line", source: "// ast-grep-ignore: log\nf(a);\nf(b);", matches: ["f(b)"] },
  { name: "not the next statement", source: "f(a);\n// ast-grep-ignore: log\n\nf(b);", matches: ["f(a)", "f(b)"] }
];

it.each(cases)("filters $name suppressions before reporting and updating", async ({ source, matches }) => {
  const result = await run(["scan", "-r", "rule.yml", "--json=stream", "-U", "a.ts"], {
    "/rule.yml": JSON.stringify(rule), "/a.ts": source
  });
  expect(result).toMatchObject({ exitCode: 0, stderr: "" });
  const rows = result.stdout.trim().split("\n").filter(Boolean).map(line => JSON.parse(line));
  expect(rows.map(row => row.text)).toEqual(matches);
  let updated = source;
  for (const text of matches) updated = updated.replace(text, "g()");
  expect(new TextDecoder().decode(await readFuseFile(result.fs, "/a.ts"))).toBe(updated);
  expect(fixEdit).toHaveBeenCalledTimes(matches.length);
  expect(transformations).toHaveBeenCalledTimes(matches.length);
});

it("keeps other rule IDs eligible using the same parsed file", async () => {
  const source = cases[0]!.source;
  const result = await run(["scan", "--inline-rules", JSON.stringify([rule, { ...rule, id: "other" }]),
    "--json=compact", "-U", "a.ts"], { "/a.ts": source });
  expect(result).toMatchObject({ exitCode: 0, stderr: "" });
  expect(JSON.parse(result.stdout).map((row: { ruleId: string }) => row.ruleId)).toEqual(["other"]);
  expect(new TextDecoder().decode(await readFuseFile(result.fs, "/a.ts")))
    .toBe("// ast-grep-ignore: log\ng();");
  expect(vi.mocked(parseCode).mock.calls.filter(([text]) => text === source)).toHaveLength(1);
  expect(collectSuppressions).toHaveBeenCalledTimes(1);
});

it("does not expand suppressed replacements or charge their match/output budgets", async () => {
  const source = "// ast-grep-ignore: log\nf(a); f(b);";
  const result = await run(["scan", "--inline-rules", JSON.stringify({ ...rule, fix: "$X".repeat(1024) }),
    "--json=stream", "-U", "a.ts"], { "/a.ts": source }, "", { maxMatches: 1, maxOutputBytes: 1 });
  expect(result).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
  expect(fixEdit).not.toHaveBeenCalled();
  expect(transformations).not.toHaveBeenCalled();
  expect(new TextDecoder().decode(await readFuseFile(result.fs, "/a.ts"))).toBe(source);
});

it("preserves run search and rewrite behavior through sg", async () => {
  const source = cases[0]!.source;
  const result = await run(["run", "-p", "f($X)", "-r", "g()", "--json=stream", "-U", "a.ts"],
    { "/a.ts": source }, "", {}, { command: "sg" });
  expect(result).toMatchObject({ exitCode: 0, stderr: "" });
  expect(JSON.parse(result.stdout).text).toBe("f(a)");
  expect(new TextDecoder().decode(await readFuseFile(result.fs, "/a.ts")))
    .toBe("// ast-grep-ignore: log\ng();");
});

it("suppresses error diagnostics on stdin without requiring update mode", async () => {
  const result = await run(["scan", "--inline-rules", JSON.stringify(rule), "--stdin"], {}, cases[0]!.source);
  expect(result).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
});

it.each([
  { limits: { maxInputBytes: 1 }, error: "byte limit" },
  { limits: { maxMatches: 1 }, error: "match limit" },
  { limits: { maxOutputBytes: 1 }, error: "output byte limit" }
])("retains $error enforcement with suppressed and visible matches", async ({ limits, error }) => {
  const source = "// ast-grep-ignore: log\nf(a);\nf(b); f(c);";
  const result = await run(["scan", "--inline-rules", JSON.stringify(rule), "--json=stream", "-U", "a.ts"],
    { "/a.ts": source }, "", limits);
  expect(result.exitCode).toBe(2);
  expect(result.stderr).toContain(error);
  expect(new TextDecoder().decode(await readFuseFile(result.fs, "/a.ts"))).toBe(source);
});

it("honors cancellation while collecting directives", () => {
  const tree = parseCode(cases[0]!.source, "TS");
  const controller = new AbortController();
  const reason = new Error("cancel suppression scan");
  controller.abort(reason);
  expect(() => collectSuppressions(tree, controller.signal)).toThrow(reason);
});
