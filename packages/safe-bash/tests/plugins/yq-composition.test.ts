import assert from "node:assert/strict";
import test from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createMemoryFuseFileSystem } from "../../src/index.js";
import { createYqCommand } from "../../src/commands/yq/index.js";

test("bundled yq composes virtual files with bounded native operators", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/config.yml", new TextEncoder().encode('name: "$pet"\nitems: [1,[2,[3]]]\ndate: 2023-02-02T01:38:49Z\n'));
    for (const [args, expected] of [
      [["-ojson", "-I0", 'load("config.yml") | with(.name; . |= envsubst) | [.name, (.items | flatten(1)), (.date | to_unix), ("hello" | @base64)]'],
        [0, '["cat",[1,2,[3]],1675301929,"aGVsbG8="]\n', ""]],
      [["--security-disable-file-ops", 'load_str("config.yml")'],
        [1, "", "Error: file operations have been disabled\n"]],
    ] as const) {
      let stdout = "", stderr = "";
      const result = await createYqCommand().execute({
        command: "yq", ...createCommandArguments(args), cwd: "/", env: { pet: "cat" }, fs,
        stdin: toByteSource("null"), signal: new AbortController().signal,
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.deepEqual([result.exitCode, stdout, stderr], expected);
    }
  } finally { await fs.destroy(); }
});
