import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { expect, test } from "vitest";
import { createDotCommand } from "./index.js";

test("dot renders both graphs in a single stdin stream", async () => {
  let stdout = "",
    stderr = "";
  const result = await createDotCommand().execute({
    command: "dot",
    args: createCommandArguments(["-Tcanon"]).args,
    cwd: "/",
    env: {},
    fs: createMemoryFuseFileSystem(),
    stdin: toByteSource("digraph first { a -> b } graph second { c -- d }"),
    signal: new AbortController().signal,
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
  expect(stderr).toBe("");
  expect(stdout).toBe('digraph "first" {\n"a" -> "b";\n}\ngraph "second" {\n"c" -- "d";\n}\n');
});
