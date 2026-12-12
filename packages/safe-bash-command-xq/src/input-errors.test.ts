import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { createXqCommand } from "./index.js";

for (const files of [
  ["/missing.xml"],
  ["/missing.xml", "/valid.xml"],
  ["/valid.xml", "/missing.xml"],
]) {
  for (const stdin of ["", "<stdin>unused</stdin>"]) {
    test(`xq skips unreadable operands with ${stdin ? "valid" : "empty"} stdin: ${files.join(" ")}`, async () => {
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/valid.xml", new TextEncoder().encode("<r>value</r>"));
      let stdout = "", stderr = "";
      const result = await createXqCommand().execute({
        command: "xq", args: ["-c", ".", ...files], cwd: "/", env: {}, fs,
        stdin: toByteSource(stdin), signal: new AbortController().signal,
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, 2);
      assert.equal(stdout, files.includes("/valid.xml") ? '{"r":"value"}\n' : "");
      assert.equal(stderr, "jq: error: Could not open file /missing.xml: No such file or directory\n");
    });
  }
}

for (const xml of ["<r>value</r>", "", "<r>"]) {
  test(`xq preserves XML validation for a readable file: ${JSON.stringify(xml)}`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.xml", new TextEncoder().encode(xml));
    let stdout = "", stderr = "";
    const result = await createXqCommand().execute({
      command: "xq", args: ["-c", ".", "/input.xml"], cwd: "/", env: {}, fs,
      stdin: toByteSource(""), signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    const valid = xml === "<r>value</r>";
    assert.equal(result.exitCode, valid ? 0 : 1);
    assert.equal(stdout, valid ? '{"r":"value"}\n' : "");
    if (valid) assert.equal(stderr, "");
    else assert.ok(stderr.includes("Invalid XML:"), stderr);
  });
}
