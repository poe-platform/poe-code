import { readFileSync } from "node:fs";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { describe, expect, it } from "vitest";
import { run } from "./test-support.js";

const corpus = JSON.parse(readFileSync(new URL("../fixtures/native-absent-captures.json", import.meta.url), "utf8")) as {
  version: string;
  cases: { name: string; source: string; pattern: string; rewrite: string; matches: unknown[]; updated: string }[];
};

describe(corpus.version, () => {
  it.each(corpus.cases)("omits absent captures in $name", async fixture => {
    const args = ["run", "-l", "ts", "-p", fixture.pattern, "-r", fixture.rewrite];
    const json = await run([...args, "--stdin", "--json=stream"], {}, fixture.source);
    expect(json).toMatchObject({ exitCode: 0, stderr: "" });
    expect(json.stdout.trim().split("\n").map(line => JSON.parse(line))).toMatchObject(fixture.matches);
    const updated = await run([...args, "-U", "input.ts"], { "/input.ts": fixture.source });
    expect(updated).toMatchObject({ exitCode: 0, stderr: "" });
    expect(new TextDecoder().decode(await readFuseFile(updated.fs, "/input.ts"))).toBe(fixture.updated);
  });
});

it("accounts for absent captures as zero bytes while preserving atomic file updates", async () => {
  const source = "x;";
  const args = ["-p", "x", "-r", "$B$$$B".repeat(32), "-U", "input.ts"];
  const exact = await run(args, { "/input.ts": source }, "", { maxOutputBytes: 17 });
  expect(exact).toMatchObject({ exitCode: 0, stdout: "input.ts:1:x;\n;\n", stderr: "" });
  expect(new TextDecoder().decode(await readFuseFile(exact.fs, "/input.ts"))).toBe(";");
  const rejected = await run(args, { "/input.ts": source }, "", { maxOutputBytes: 16 });
  expect(rejected.exitCode).toBe(2);
  expect(rejected.stderr).toContain("output byte limit exceeded");
  expect(new TextDecoder().decode(await readFuseFile(rejected.fs, "/input.ts"))).toBe(source);
});
