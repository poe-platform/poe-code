import { readFileSync } from "node:fs";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { describe, expect, it } from "vitest";
import { run } from "./test-support.js";

const corpus = JSON.parse(readFileSync(new URL("../fixtures/native-output.json", import.meta.url), "utf8")) as {
  version: string;
  cases: { name: string; source: string; args: string[]; stdout: string; stderr: string; exitCode: number; updated: string }[];
};

describe(`${corpus.version} complete output`, () => {
  it.each(corpus.cases)("$name", async fixture => {
    const result = await run([...fixture.args, "input.ts"], { "/input.ts": fixture.source });
    expect(result.exitCode).toBe(fixture.exitCode);
    expect(result.stderr).toBe(fixture.stderr);
    if (fixture.args.includes("--json=compact"))
      expect(JSON.parse(result.stdout)).toEqual(JSON.parse(fixture.stdout));
    else expect(result.stdout).toBe(fixture.stdout);
    expect(new TextDecoder().decode(await readFuseFile(result.fs, "/input.ts"))).toBe(fixture.updated);
  });
});
