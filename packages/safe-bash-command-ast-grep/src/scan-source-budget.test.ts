import { applyEdits, findMatches, parseCode } from "@poe-code/ts-ast";
import { shellValueByteLength } from "safe-bash-contracts/value";
import { beforeEach, expect, it, vi } from "vitest";
import { diffOutput } from "./output.js";
import { parseOptions } from "./options.js";
import { run } from "./test-support.js";

vi.mock("safe-bash-contracts/value", { spy: true });
beforeEach(() => vi.clearAllMocks());
const rule = { id: "style", language: "TypeScript", rule: { pattern: "console.log($A)" },
  fix: "logger.info($A)", severity: "warning", message: "Use logger", note: "Keep the value" };

it.each([
  "console.log(a);\nconsole.log(b);\nconsole.log(c);\n",
  "console.log(a);\nconsole.log(a);\nconsole.log(a);",
  '// é😀\r\nconsole.log("é😀");\r\nconsole.log(b);\r\n',
  "console.log(\n  a\n);\nconsole.log(b);\n"
])("measures source bytes once while preserving each complete patch: %j", async source => {
  const args = ["scan", "--inline-rules", JSON.stringify(rule), "a.ts"];
  const result = await run(args, { "/a.ts": source });
  expect(result).toMatchObject({ exitCode: 0, stderr: "" });
  expect(vi.mocked(shellValueByteLength).mock.calls.filter(([text]) => text === source)).toHaveLength(1);
  let expected = "";
  for (const match of findMatches(parseCode(source, "TypeScript"), rule.rule)) {
    const edit = { range: match.node.range, replacement: `logger.info(${match.captures.A!.text})` };
    expected += "a.ts\nwarning[style]: Use logger\n";
    expected += [...diffOutput(source, applyEdits(source, [edit]), parseOptions(args))].join("");
    expected += "Note:\nKeep the value\n\n";
  }
  expect(result.stdout).toBe(expected);
});

it("does not measure the whole source for a scan without rewrite previews", async () => {
  const source = "console.log(a);\nconsole.log(b);\n";
  const result = await run(["scan", "--inline-rules", JSON.stringify(rule), "--json=compact", "a.ts"], { "/a.ts": source });
  expect(result).toMatchObject({ exitCode: 0, stderr: "" });
  expect(vi.mocked(shellValueByteLength).mock.calls.filter(([text]) => text === source)).toHaveLength(0);
});
