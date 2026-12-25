import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createTreeCommand } from "./index.js";

// Recorded tree 2.2.1 outputs; listed names are data, including `.` and `..`.
test("path lists retain top-level dot names and filter nested hidden names", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  fs.lookup = async () => { throw new Error("listed paths must not be looked up"); };
  for (const [input, flags, expected] of [
    ["./a\n", [], ".\n`-- .\n    `-- a\n\n2 directories, 1 file\n"],
    ["../b\n", [], ".\n`-- ..\n    `-- b\n\n2 directories, 1 file\n"],
    ["./a\n../b\n/a/c\n", [], ".\n|-- .\n|   `-- a\n|-- ..\n|   `-- b\n`-- a\n    `-- c\n\n4 directories, 3 files\n"],
    [".a/b\n", [], ".\n`-- .a\n    `-- b\n\n2 directories, 1 file\n"],
    [".hidden\na/.b\na/visible\n", [], ".\n|-- .hidden\n`-- a\n    `-- visible\n\n2 directories, 2 files\n"],
    [".hidden\na/.b\na/visible\n", ["-a"], ".\n|-- .hidden\n`-- a\n    |-- .b\n    `-- visible\n\n2 directories, 3 files\n"],
    [".a/b\nvisible\n", ["-I", ".a"], ".\n`-- visible\n\n1 directory, 1 file\n"],
    [".a/.b\nvisible\n", ["--prune"], ".\n`-- visible\n\n1 directory, 1 file\n"],
  ] as const) await t.test(`${JSON.stringify(input)} ${flags.join(" ")}`, async () => {
    let stdout = "", stderr = "";
    const result = await createTreeCommand().execute({
      command: "tree", args: ["--fromfile", ...flags, "."], cwd: "/", env: { LC_ALL: "C", TZ: "UTC0" },
      fs, stdin: toByteSource(input), signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.deepEqual({ exitCode: result.exitCode, stdout, stderr }, { exitCode: 0, stdout: expected, stderr: "" });
  });
});
