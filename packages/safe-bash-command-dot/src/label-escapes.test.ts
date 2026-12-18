import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { expect, test } from "vitest";
import { createDotCommand } from "./index.js";

test("dot expands graph and edge labels through its engine", async () => {
  let stdout = "",
    stderr = "";
  const result = await createDotCommand().execute({
    command: "dot",
    args: createCommandArguments(["-Tsvg"]).args,
    cwd: "/",
    env: {},
    fs: createMemoryFuseFileSystem(),
    signal: new AbortController().signal,
    stdin: toByteSource(
      String.raw`digraph Named { label="\G"; a -> b [label="\T / \H / \E / \\E"] }`
    ),
    stdout: {
      async write(bytes) {
        stdout += new TextDecoder().decode(bytes);
      }
    },
    stderr: {
      async write(bytes) {
        stderr += new TextDecoder().decode(bytes);
      }
    }
  });
  expect(result.exitCode, stderr).toBe(0);
  expect(stdout).toContain(">Named</text>");
  expect(stdout).toContain(String.raw`>a / b / a-&gt;b / \E</text>`);
});
