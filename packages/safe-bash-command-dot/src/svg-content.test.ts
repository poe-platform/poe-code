import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { expect, test } from "vitest";
import { createDotCommand } from "./index.js";

test("dot's published engine preserves rich labels, shapes and hyperlinks", async () => {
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
      'digraph { a [shape=hexagon,label=<<B>Bold</B>>,URL="/node"]; a -> b [arrowhead=diamond] }'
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
  expect(stderr).toBe("");
  expect(stdout).toContain('font-weight="bold"');
  expect(stdout).toContain('href="/node"');
  expect(stdout).toContain('class="arrowhead"');
  expect(
    stdout
      .split('points="')
      .slice(1)
      .map((points) => points.split('"')[0]!.split(" ").length)
  ).toEqual([4, 6]);
});
