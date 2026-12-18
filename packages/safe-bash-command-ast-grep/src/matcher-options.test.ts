import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { expect, it } from "vitest";
import { parseOptions } from "./options.js";
import { run } from "./test-support.js";

// ast-grep 0.45.3 crates/cli/src/run.rs: MatcherArg and build_pattern.
it.each([
  ["--kind", "call_expression", { kind: "call_expression" }],
  ["-k", "call_expression", { kind: "call_expression" }],
  ["--selector", "call_expression", { pattern: "f($X)", selector: "call_expression" }],
  ["--strictness", "signature", { pattern: "f($X)", strictness: "signature" }]
])("accepts separate and equals values for %s", (flag, value, expected) => {
  const prefix = flag === "--selector" || flag === "--strictness" ? ["-p", "f($X)"] : [];
  expect(parseOptions([...prefix, flag, value])).toMatchObject(expected);
  expect(parseOptions([...prefix, `${flag}=${value}`])).toMatchObject(expected);
});

it("accepts attached -k values", () => {
  expect(parseOptions(["-kcall_expression"])).toMatchObject({ kind: "call_expression" });
});

it("selects a pattern subtree and preserves its capture, range and targeted rewrite", async () => {
  const source = "// é\nf(a); g(b);";
  const result = await run([
    "run", "-p", "const value = f($X);", "--selector", "call_expression",
    "-r", "h($X)", "-U", "--json=compact", "a.ts"
  ], { "/a.ts": source });
  expect(result.exitCode).toBe(0);
  expect(result.stderr).toBe("");
  expect(JSON.parse(result.stdout)).toMatchObject([{
    text: "f(a)", replacement: "h(a)",
    range: { byteOffset: { start: 6, end: 10 } },
    metaVariables: { single: { X: { text: "a" } } }
  }]);
  expect(new TextDecoder().decode(await readFuseFile(result.fs, "/a.ts"))).toBe("// é\nh(a); g(b);");
});

it.each([
  ["cst", ["f(a)"]], ["smart", ["f(a)"]], ["ast", ["f(a)"]],
  ["relaxed", ["f(a)"]], ["signature", ["f(a)", "g(b)"]], ["template", ["f(a)"]]
])("applies %s strictness through the shared matcher", async (strictness, texts) => {
  const result = await run([
    "--stdin", "-l", "ts", "-p", "f($X)", "--strictness", strictness, "--json=compact"
  ], {}, "f(a); g(b);");
  expect(result.exitCode).toBe(0);
  expect(result.stderr).toBe("");
  expect(JSON.parse(result.stdout).map((row: { text: string }) => row.text)).toEqual(texts);
});

it("combines selector and strictness while preserving plain pattern searches", async () => {
  const source = "f(a); g(b);";
  const selected = await run([
    "--stdin", "-l", "ts", "-p", "const x = f($X)",
    "--selector=call_expression", "--strictness=signature", "--json=compact"
  ], {}, source);
  expect(selected.exitCode).toBe(0);
  expect(selected.stderr).toBe("");
  expect(JSON.parse(selected.stdout).map((row: { text: string }) => row.text)).toEqual(["f(a)", "g(b)"]);
  const plain = await run(["--stdin", "-l", "ts", "-p", "f($X)", "--json=compact"], {}, source);
  expect(plain.exitCode).toBe(0);
  expect(plain.stderr).toBe("");
  expect(JSON.parse(plain.stdout)).toMatchObject([{ text: "f(a)" }]);
});

it("matches kinds without a pattern and reports a neighboring no-match", async () => {
  const matched = await run(["--kind", "call_expression", "--json=compact", "a.ts"], { "/a.ts": "f(a); g(b);" });
  expect(matched.exitCode).toBe(0);
  expect(matched.stderr).toBe("");
  expect(JSON.parse(matched.stdout)).toMatchObject([{ text: "f(a)" }, { text: "g(b)" }]);
  const absent = await run(["--kind", "function_declaration", "--json=compact", "a.ts"], { "/a.ts": "f(a);" });
  expect(absent.exitCode).toBe(1);
  expect(absent.stderr).toBe("");
  expect(JSON.parse(absent.stdout)).toEqual([]);
});

it("rewrites kind matches through the sg alias", async () => {
  const result = await run(["-kcall_expression", "-r", "removed()", "-U", "a.ts"], {
    "/a.ts": "f(a); const x = 1;"
  }, "", {}, { command: "sg" });
  expect(result.exitCode).toBe(0);
  expect(result.stderr).toBe("Applied 1 changes\n");
  expect(new TextDecoder().decode(await readFuseFile(result.fs, "/a.ts"))).toBe("removed(); const x = 1;");
});

it.each([
  [["--selector", "call_expression"], "--selector and --strictness require --pattern"],
  [["--strictness", "smart"], "--selector and --strictness require --pattern"],
  [["-k", "call_expression", "-p", "f($X)"], "--kind cannot be combined with --pattern, --selector or --strictness"],
  [["-k", "call_expression", "--selector", "call_expression"], "--kind cannot be combined with --pattern, --selector or --strictness"],
  [["-k", "call_expression", "--strictness", "smart"], "--kind cannot be combined with --pattern, --selector or --strictness"],
  [["-p", "f($X)", "--strictness", "unknown"], "invalid strictness"],
  [["scan", "--inline-rules", "{}", "--kind", "call_expression"], "scan language and patterns belong in rules"],
  [["scan", "--inline-rules", "{}", "--selector", "call_expression"], "scan language and patterns belong in rules"],
  [["scan", "--inline-rules", "{}", "--strictness", "smart"], "scan language and patterns belong in rules"]
] as const)("rejects invalid matcher arguments %j before updating files", async (args, error) => {
  const result = await run([...args, ...(args[0] === "scan" ? [] : ["-r", "removed()"]), "-U", "a.ts"], { "/a.ts": "f(a);" });
  expect(result.exitCode).toBe(2);
  expect(result.stdout).toBe("");
  expect(result.stderr).toBe(`ast-grep: ${error}\n`);
  expect(new TextDecoder().decode(await readFuseFile(result.fs, "/a.ts"))).toBe("f(a);");
});

it("keeps kind rewrites within match and output limits", async () => {
  for (const limits of [{ maxMatches: 1 }, { maxOutputBytes: 1 }]) {
    const result = await run(["-k", "call_expression", "-r", "removed()", "-U", "a.ts"], {
      "/a.ts": "f(a); g(b);"
    }, "", limits);
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain("limit exceeded");
    expect(new TextDecoder().decode(await readFuseFile(result.fs, "/a.ts"))).toBe("f(a); g(b);");
  }
});
