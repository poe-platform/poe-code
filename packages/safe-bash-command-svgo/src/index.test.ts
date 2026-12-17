import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { expect, test } from "vitest";
import { createSvgoCommand, svgoCommands } from "./index.js";
test("validates resource settings before registration", () => {
  expect(() => createSvgoCommand({ limits: { maxInputBytes: -1 } })).toThrow();
});
test("refuses a duplicate without replacing it", () => {
  const plugin = svgoCommands();
  let registered = false;
  expect(() =>
    plugin.setup({
      commands: {
        has: () => true,
        register: () => {
          registered = true;
        }
      }
    } as never)
  ).toThrow("already registered");
  expect(registered).toBe(false);
});

test("preserves switch groups when optimizing a virtual file in place", async () => {
  const fs = createMemoryFuseFileSystem();
  const source = '<svg><switch><g><circle r="5"/><circle cx="20" r="5"/></g></switch></svg>';
  await writeFuseFile(fs, "/drawing.svg", new TextEncoder().encode(source));
  let stdout = "";
  let stderr = "";
  const result = await createSvgoCommand().execute({
    command: "svgo",
    args: createCommandArguments(["drawing.svg", "--multipass", "--quiet"]).args,
    cwd: "/",
    env: {},
    fs,
    signal: new AbortController().signal,
    stdin: toByteSource(""),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  expect(result.exitCode, stderr).toBe(0);
  expect(stdout).toBe("");
  expect(stderr).toBe("");
  expect(new TextDecoder().decode(await readFuseFile(fs, "/drawing.svg"))).toBe(source);
});
