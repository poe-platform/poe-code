import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { expect, test } from "vitest";
import { createDotCommand } from "./index.js";

test("dot preserves quoted punctuation through canonical output", async () => {
  let source = 'digraph { subgraph "{" { "{" -> b }; a "->" b }';
  for (const format of ["canon", "dot_json"]) {
    let stdout = "",
      stderr = "";
    const result = await createDotCommand().execute({
      command: "dot",
      args: createCommandArguments([`-T${format}`]).args,
      cwd: "/",
      env: {},
      fs: createMemoryFuseFileSystem(),
      signal: new AbortController().signal,
      stdin: toByteSource(source),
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
    if (format === "canon") {
      expect(stdout).toContain('subgraph "{"');
      expect(stdout).toContain('"{" -> "b"');
      source = stdout;
    } else {
      const graph = JSON.parse(stdout);
      expect(graph.objects.map((object: { name: string }) => object.name)).toEqual([
        "{",
        "{",
        "b",
        "a",
        "->"
      ]);
      expect(graph.edges).toMatchObject([{ tail: 1, head: 2 }]);
      expect(graph.edges).toHaveLength(1);
    }
  }
});
