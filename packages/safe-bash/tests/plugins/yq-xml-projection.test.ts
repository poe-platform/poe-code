import assert from "node:assert/strict";
import test from "node:test";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { createYqCommand } from "../../src/commands/yq/index.js";

test("bundled yq retains XML instructions and text segments", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const input = '<?xml version="1.0"?><r id="x">before<a>1</a>after<?go ok?></r>';
    for (const [args, stdin, expected] of [
      [["-pxml", "-ojson", "-I0", "."], input, [0,
        '{"+p_xml":"version=\\"1.0\\"","r":{"+content":["before","after"],"+@id":"x","a":"1","+p_go":"ok"}}\n', ""]],
      [["-pxml", "--xml-skip-proc-inst", ".r.a"], input, [0, "1\n", ""]],
      [["-pxml", "--xml-skip-proc-inst", "."], '<!DOCTYPE r><r/>', [1, "",
        "Error: bad xml input: Invalid XML: DTD and entity declarations are forbidden\n"]],
    ] as const) {
      let stdout = "", stderr = "";
      const result = await createYqCommand().execute({
        command: "yq", ...createCommandArguments(args), cwd: "/", env: {}, fs,
        stdin: toByteSource(stdin), signal: new AbortController().signal,
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.deepEqual([result.exitCode, stdout, stderr], expected);
    }
  } finally { await fs.destroy(); }
});
