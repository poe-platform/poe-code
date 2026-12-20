import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { expect, test } from "vitest";
import { createSvgoCommand, type SvgoLimits } from "./index.js";

async function run(limits: Partial<SvgoLimits> = {}, args = ["--show-plugins"], config?: string) {
  const fs = createMemoryFuseFileSystem();
  const stdout: number[] = [];
  let stderr = "";
  try {
    if (config) await writeFuseFile(fs, "/svgo.config.mjs", new TextEncoder().encode(config));
    const result = await createSvgoCommand({ limits }).execute({
      command: "svgo", args, fs, cwd: "/", env: {},
      signal: new AbortController().signal,
      stdin: toByteSource(""),
      stdout: { async write(bytes) { stdout.push(...bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    return { ...result, stdout: Uint8Array.from(stdout), stderr };
  } finally {
    await fs.destroy();
  }
}

test("lists identical plugin bytes with one-byte and small SVG input limits", async () => {
  const expected = await run();
  expect(expected.exitCode, expected.stderr).toBe(0);
  expect(expected.stderr).toBe("");
  expect(new TextDecoder().decode(expected.stdout)).toContain("[ preset-default ]");
  for (const maxInputBytes of [1, 48, 192]) {
    const result = await run({ maxInputBytes });
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result).toEqual(expected);
  }
});

test("admits the plugin listing against its output limit before publication", async () => {
  const expected = await run({ maxInputBytes: 1 });
  expect(expected.exitCode, expected.stderr).toBe(0);
  expect(await run({ maxInputBytes: 1, maxOutputBytes: expected.stdout.length })).toEqual(expected);
  for (const maxOutputBytes of [1, expected.stdout.length - 1]) {
    const result = await run({ maxInputBytes: 1, maxOutputBytes });
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toHaveLength(0);
    expect(result.stderr).toContain("output byte limit exceeded");
  }
});

test("keeps config-file input limits while plugin listing skips config execution", async () => {
  const config = 'import fs from "node:fs"; fs.readFileSync("/svgo.config.mjs"); throw new Error("config executed");';
  const listing = await run({ maxInputBytes: 1 }, ["--show-plugins"], config);
  expect(listing.exitCode, listing.stderr).toBe(0);
  expect(listing.stderr).toBe("");
  const result = await run({ maxInputBytes: 1 }, ["-s", "<svg/>"], config);
  expect(result.exitCode).toBe(1);
  expect(result.stdout).toHaveLength(0);
  expect(result.stderr).toContain("Node file limit exceeded");
  expect(result.stderr).not.toContain("config executed");
});
