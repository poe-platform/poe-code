import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { run } from "./test-support.js";

// Recorded with ast-grep 0.45.3: scan --inline-rules <JSON> --json=compact input.ts.
const references = JSON.parse(readFileSync(new URL("../fixtures/relation-diagnostics.json", import.meta.url), "utf8")) as {
  name: string; rule: object; source: string; expected: unknown[];
}[];
it.each(references)("reports native relation diagnostics: $name", async ({ rule, source, expected }) => {
  const result = await run(["scan", "--inline-rules", JSON.stringify(rule), "--json=compact", "input.ts"],
    { "/input.ts": source }, "", {}, { command: "sg" });
  expect(result).toMatchObject({ exitCode: 0, stderr: "" });
  expect(JSON.parse(result.stdout)).toEqual(expected);
});

it.each(["compact", "stream"])("accounts for secondary locations in %s output before writing fixes", async format => {
  const source = `function f(){foo(x);${" ".repeat(300)}}`;
  const rule = { id: "bounded", language: "TypeScript", rule: {
    pattern: "foo($X)", inside: { kind: "function_declaration", stopBy: "end" }
  }, fix: "bar($X)" };
  const args = ["scan", "--inline-rules", JSON.stringify(rule), `--json=${format}`, "-U", "input.ts"];
  const accepted = await run(args, { "/input.ts": source });
  expect(accepted).toMatchObject({ exitCode: 0, stderr: "" });
  const bytes = new TextEncoder().encode(accepted.stdout).length;
  const rejected = await run(args, { "/input.ts": source }, "", { maxOutputBytes: bytes - 2 });
  expect(rejected.exitCode).toBe(2);
  expect(rejected.stderr).toContain("output byte limit exceeded");
  expect(new TextDecoder().decode(await readFuseFile(rejected.fs, "/input.ts"))).toBe(source);
});
