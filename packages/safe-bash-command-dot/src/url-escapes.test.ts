import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { expect, test } from "vitest";
import { createDotCommand } from "./index.js";

test.each([{ args: [] }, { args: ["/input.dot"] }])("dot preserves literal URL placeholders with input arguments $args", async ({ args }) => {
  const input = new TextEncoder().encode(String.raw`digraph G { a [URL="/literal/\\N"]; b [href="/active/\N"] }`);
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.dot", input);
  let output = "";
  let stderr = "";
  const command = createDotCommand();
  const result = await command.execute({
    command: command.name,
    args: createCommandArguments(["-Tcmapx", ...args]).args,
    cwd: "/", env: {}, fs,
    stdin: toByteSource(input),
    stdout: { async write(bytes) { output += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    signal: new AbortController().signal
  });
  expect(result.exitCode, stderr).toBe(0);
  expect(output).toContain(String.raw`href="/literal/\N"`);
  expect(output).toContain('href="/active/b"');
  expect(await readFuseFile(fs, "/input.dot")).toEqual(input);
});
