import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { expect, test } from "vitest";
import { createNeatoCommand } from "./index.js";

// Graphviz 2.43.0 CLI: initial defaults are overridden, explicit objects are not.
test("CLI attributes override initial declarations through the public entry", async () => {
  let stdout = "", stderr = "";
  const result = await createNeatoCommand().execute({
    command: "neato",
    args: createCommandArguments(["-Tdot_json", "-Gbgcolor=blue", "-Ncolor=blue", "-Ecolor=blue"]).args,
    cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
    signal: new AbortController().signal,
    stdin: toByteSource("graph { bgcolor=red;node[color=red];edge[color=red];a;b[color=green];a--b;b--c[color=green] }"),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  expect(result.exitCode, stderr).toBe(0);
  expect(stderr).toBe("");
  expect(JSON.parse(stdout)).toMatchObject({
    bgcolor: "blue", objects: [{ color: "blue" }, { color: "green" }, { color: "blue" }],
    edges: [{ color: "blue" }, { color: "green" }]
  });
});
