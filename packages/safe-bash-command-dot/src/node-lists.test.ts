import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { expect, test } from "vitest";
import { createDotCommand } from "./index.js";

test("dot renders every comma-list edge using the published graph engine", async () => {
  let stdout = "", stderr = "";
  const result = await createDotCommand().execute({
    command: "dot", args: createCommandArguments(["-Tplain-ext"]).args,
    cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
    signal: new AbortController().signal,
    stdin: toByteSource('digraph { a:p,b:q -> c:r,d:t [label=shared] }'),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  expect(result.exitCode, stderr).toBe(0);
  expect(stderr).toBe("");
  const edges = stdout.split("\n").filter(line => line.startsWith("edge "));
  expect(edges.map(line => line.split(" ").slice(1, 3))).toEqual([
    ['"a:p"', '"c:r"'], ['"a:p"', '"d:t"'], ['"b:q"', '"c:r"'], ['"b:q"', '"d:t"']
  ]);
  expect(edges.every(line => line.includes('"shared"'))).toBe(true);
});
