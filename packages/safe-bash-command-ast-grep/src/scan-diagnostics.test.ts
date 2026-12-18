import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { expect, it } from "vitest";
import { run } from "./test-support.js";

// Recorded against ast-grep 0.45.3: scan --inline-rules <JSON> --json=compact input.ts.
const rule = { id: "call", language: "TypeScript", rule: { pattern: "f($X)" } };
const files = { "/input.ts": "f(a);" };
it.each([
  [undefined, 0, "hint"], ["hint", 0, "hint"], ["info", 0, "info"],
  ["warning", 0, "warning"], ["error", 1, "error"], ["off", 0, undefined]
])("scan honors severity %s", async (severity, exitCode, reported) => {
  const result = await run(["scan", "--inline-rules", JSON.stringify({ ...rule, severity }),
    "--json=compact", "input.ts"], files);
  expect(result.exitCode).toBe(exitCode);
  const rows = JSON.parse(result.stdout);
  expect(rows).toHaveLength(reported ? 1 : 0);
  if (reported) expect(rows[0]).toMatchObject({ ruleId: "call", severity: reported, note: null, message: "" });
  expect(new TextDecoder().decode(await readFuseFile(result.fs, "/input.ts"))).toBe("f(a);");
});

it("succeeds on clean scans and preserves run's no-match status", async () => {
  const scan = await run(["scan", "--inline-rules", JSON.stringify({ ...rule, severity: "error" }),
    "--json=compact", "input.ts"], { "/input.ts": "g(a);" });
  expect(scan).toMatchObject({ exitCode: 0, stdout: "[]\n", stderr: "" });
  expect((await run(["-p", "f($X)", "input.ts"], { "/input.ts": "g(a);" })).exitCode).toBe(1);
});

it("does not match or apply disabled file rules, even with tight match limits", async () => {
  const result = await run(["scan", "--inline-rules", JSON.stringify({ ...rule, severity: "off", fix: "g($X)" }),
    "--json=compact", "-U", "input.ts"], { "/input.ts": "f(a); f(b);" }, "", { maxMatches: 1 });
  expect(result).toMatchObject({ exitCode: 0, stdout: "[]\n", stderr: "" });
  expect(new TextDecoder().decode(await readFuseFile(result.fs, "/input.ts"))).toBe("f(a); f(b);");
});

it.each([false, true])("counts only outstanding error diagnostics when update=%s", async update => {
  const args = ["scan", "--inline-rules", JSON.stringify({ ...rule, severity: "error", fix: "g($X)" }),
    "--json=compact", ...(update ? ["-U"] : []), "input.ts"];
  const fixed = await run(args, files);
  expect(fixed.exitCode).toBe(update ? 0 : 1);
  expect(JSON.parse(fixed.stdout)[0]).toMatchObject({ replacement: "g(a)", severity: "error" });
  expect(new TextDecoder().decode(await readFuseFile(fixed.fs, "/input.ts"))).toBe(update ? "g(a);" : "f(a);");
  args[2] += "\n---\n" + JSON.stringify({ ...rule, id: "remaining", severity: "error" });
  expect((await run(args, files)).exitCode).toBe(1);
});

it("expands message captures and preserves literal notes in JSON and text", async () => {
  const yaml = JSON.stringify({ ...rule, rule: { pattern: "f($X, $$$ARGS)" },
    message: "Use $X with $$$ARGS; $MISSING; $$X", note: "Keep $X literal" });
  const result = await run(["scan", "--inline-rules", yaml, "--json=compact", "input.ts"],
    { "/input.ts": "f(a, b, c);" });
  expect(result.exitCode).toBe(0);
  expect(JSON.parse(result.stdout)[0]).toMatchObject({
    message: "Use a with b, c; ; a", note: "Keep $X literal", severity: "hint"
  });
  const text = await run(["scan", "--inline-rules", yaml, "input.ts"], { "/input.ts": "f(a, b, c);" });
  expect(text.exitCode).toBe(0);
  expect(text.stdout).toContain("help[call]: Use a with b, c; ; a\n");
  expect(text.stdout).toContain("Keep $X literal\n");
});

it.each([{ severity: "invalid" }, { severity: "Warning" }, { severity: 1 }, { note: ["bad"] }])(
  "rejects invalid diagnostic fields %j before writes", async fields => {
    const result = await run(["scan", "--inline-rules", JSON.stringify({ ...rule, fix: "g($X)", ...fields }),
      "-U", "input.ts"], files);
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain("invalid " + Object.keys(fields)[0]);
    expect(new TextDecoder().decode(await readFuseFile(result.fs, "/input.ts"))).toBe("f(a);");
  }
);

it("reports errors through sg and stdin", async () => {
  const result = await run(["scan", "--inline-rules", JSON.stringify({ ...rule, severity: "error", fix: "g($X)" }),
    "--stdin", "--json=compact"], {}, "f(a);", {}, { command: "sg" });
  expect(result.exitCode).toBe(1);
  expect(JSON.parse(result.stdout)[0]).toMatchObject({ file: "STDIN", severity: "error" });
});

it("retains upstream's off-rule stdin diagnostics and accepts a null note", async () => {
  const result = await run(["scan", "--inline-rules", JSON.stringify({ ...rule, severity: "off", note: null }),
    "--stdin", "--json=stream"], {}, "f(a);");
  expect(result.exitCode).toBe(0);
  expect(JSON.parse(result.stdout)).toMatchObject({ file: "STDIN", severity: "off", note: null });
});

it("bounds JSON diagnostic output before applying fixes", async () => {
  const result = await run(["scan", "--inline-rules", JSON.stringify({ ...rule,
    message: "Use $X", note: "Details".repeat(20), fix: "g($X)" }), "--json=stream", "-U", "input.ts"],
    files, "", { maxOutputBytes: 64 });
  expect(result.exitCode).toBe(2);
  expect(result.stderr).toContain("output byte limit exceeded");
  expect(new TextDecoder().decode(await readFuseFile(result.fs, "/input.ts"))).toBe("f(a);");
});

it("keeps unknown YAML rewrite captures invalid", async () => {
  const result = await run(["scan", "--inline-rules", JSON.stringify({ ...rule, fix: "g($MISSING)" }),
    "-U", "input.ts"], files);
  expect(result.exitCode).toBe(2);
  expect(result.stderr).toContain("Unknown rewrite capture");
  expect(new TextDecoder().decode(await readFuseFile(result.fs, "/input.ts"))).toBe("f(a);");
});
