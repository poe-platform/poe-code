import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSvgoCommand } from "../src/commands/svgo/index.js";

test("published svgo preserves the coordinate system when CSS overrides viewport dimensions", async () => {
  const fs = createMemoryFuseFileSystem();
  const source = '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10" style="width:20px;height:20px"><rect width="4" height="4" fill="red"/></svg>';
  const expected = '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10" style="width:20px;height:20px"><path fill="red" d="M0 0h4v4H0z"/></svg>';
  try {
    await writeFuseFile(fs, "/in.svg", new TextEncoder().encode(source));
    for (const options of [[], ["--multipass", "--pretty", "-p", "3"]]) {
      const result = await createSvgoCommand().execute({
        command: "svgo",
        args: createCommandArguments(["in.svg", "-o", "out.svg", "--quiet", ...options]).args,
        fs, cwd: "/", env: {}, signal: new AbortController().signal, stdin: toByteSource(""),
        stdout: { async write() { assert.fail("unexpected stdout"); } },
        stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } }
      });
      assert.deepEqual(result, { exitCode: 0 });
      const output = new TextDecoder().decode(await readFuseFile(fs, "/out.svg"));
      assert.equal(output.split("\n").map(line => line.trim()).join(""), expected);
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/in.svg")), source);
    }
    const existingViewBox = '<svg width="10" height="10" viewBox="0 0 10 10" style="width:20px;height:20px"><text x="1.23456">Hi</text></svg>';
    let stdout = "";
    assert.deepEqual(await createSvgoCommand().execute({
      command: "svgo", args: createCommandArguments(["-", "-p", "2"]).args,
      fs, cwd: "/", env: {}, signal: new AbortController().signal, stdin: toByteSource(existingViewBox),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } }
    }), { exitCode: 0 });
    assert.equal(stdout, '<svg width="10" height="10" style="width:20px;height:20px" viewBox="0 0 10 10"><text x="1.23">Hi</text></svg>');
  } finally { await fs.destroy(); }
});
