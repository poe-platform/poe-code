import { beforeEach, expect, it, vi } from "vitest";
import picomatch from "picomatch";
import { registerYieldCheckpoint } from "safe-bash-contracts/yield";
import { run } from "./test-support.js";

vi.mock("picomatch", { spy: true });
beforeEach(() => vi.clearAllMocks());

const rule = { id: "style", language: "TypeScript", rule: { pattern: "console.log($A)" } };
const files = { "/src/a.ts": "console.log(a);", "/src/.b.ts": "console.log(b);" };

it("compiles reached rule globs once per invocation while retaining file and rule order", async () => {
  const rules = [
    { ...rule, files: ["*.ts"], ignores: ["skip.ts"] },
    { ...rule, id: "case", files: [{ glob: "SRC/*.TS", caseInsensitive: true }] }
  ];
  for (let invocation = 0; invocation < 2; invocation++) {
    vi.clearAllMocks();
    const result = await run(["scan", "--inline-rules", JSON.stringify(rules), "--json=compact", ...Object.keys(files)], files);
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    expect(JSON.parse(result.stdout).map((row: { file: string; ruleId: string }) => [row.file, row.ruleId]))
      .toEqual([["src/a.ts", "style"], ["src/a.ts", "case"], ["src/.b.ts", "style"], ["src/.b.ts", "case"]]);
    expect(picomatch).toHaveBeenCalledTimes(3);
  }
});

it.each([
  { severity: "off", files: [""] },
  { language: "JavaScript", files: [""] },
  { files: ["*.ts", ""] },
  { files: ["*.js"], ignores: [""] },
  { ignores: ["*.ts", ""] }
])("leaves unreachable glob errors lazy: %j", async fields => {
  const result = await run(["scan", "--inline-rules", JSON.stringify({ ...rule, ...fields }), "src/a.ts"], files);
  expect(result).toMatchObject({ exitCode: 0, stderr: "" });
  expect(vi.mocked(picomatch).mock.calls.some(([glob]) => glob === "")).toBe(false);
});

it("bypasses file globs on stdin, including disabled rules", async () => {
  const result = await run(["scan", "--inline-rules", JSON.stringify({ ...rule, severity: "off", files: [""] }),
    "--stdin", "--json=compact"], {}, "console.log(a);");
  expect(result.exitCode).toBe(0);
  expect(JSON.parse(result.stdout)).toHaveLength(1);
  expect(picomatch).not.toHaveBeenCalled();
});

it("reports a reached malformed glob after earlier file output", async () => {
  const result = await run(["scan", "--inline-rules", JSON.stringify({ ...rule, files: ["a.ts", ""] }),
    "--json=stream", "src/a.ts", "src/.b.ts"], files);
  expect(result.exitCode).toBe(2);
  expect(JSON.parse(result.stdout)).toMatchObject({ file: "src/a.ts" });
  expect(result.stderr).toContain("Expected pattern to be a non-empty string");
});

it("validates malformed rule fields even with no selected files", async () => {
  const result = await run(["scan", "--inline-rules", JSON.stringify({ ...rule, files: ["unused.ts"], ignores: [42] })]);
  expect(result).toMatchObject({ exitCode: 2, stdout: "" });
  expect(result.stderr).toContain("expected a rule object");
});

it("retains suppression and budget checkpoints after caching globs", async () => {
  const controller = new AbortController();
  const reason = new Error("CPU budget exhausted");
  let checkpoints = 0;
  registerYieldCheckpoint(controller.signal, () => {
    if (++checkpoints === 5) controller.abort(reason);
  });
  await expect(run(["scan", "--inline-rules", JSON.stringify({ ...rule, files: ["*.ts"] }),
    ...Object.keys(files)], files, "", {}, { signal: controller.signal })).rejects.toBe(reason);
  expect(checkpoints).toBe(5);
  const suppressed = await run(["scan", "--inline-rules", JSON.stringify({ ...rule, files: ["*.ts"] }), "--json=compact"],
    { "/a.ts": "// ast-grep-ignore: style\nconsole.log(a);", "/b.ts": "console.log(b);" });
  expect(suppressed).toMatchObject({ exitCode: 0, stderr: "" });
  expect(JSON.parse(suppressed.stdout).map((row: { file: string }) => row.file)).toEqual(["b.ts"]);
});
