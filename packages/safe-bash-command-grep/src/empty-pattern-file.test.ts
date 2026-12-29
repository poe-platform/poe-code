import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource, type ByteSource } from "safe-bash-contracts";
import { createGrepCommand } from "./index.js";

async function run(
  command: ReturnType<typeof createGrepCommand>,
  fs: ReturnType<typeof createMemoryFuseFileSystem>,
  args: readonly string[],
  stdin: ByteSource = toByteSource("hit\nmiss\n"),
) {
  const values = createCommandArguments(args);
  let stdout = "", stderr = "";
  const result = await command.execute({
    command: "grep", args: values.args, argumentValues: values, cwd: "/", env: { LC_ALL: "C" }, fs, stdin,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    signal: new AbortController().signal,
  });
  return { ...result, stdout, stderr };
}

// GNU grep 3.11: zero patterns skip data entirely, including count output.
for (const mode of ["-G", "-E", "-F", "-P"]) {
  for (const flags of [[], ["-c"], ["-cH"], ["-cHZ"], ["-cq"], ["-cl"], ["-cx"], ["-cw"], ["-qL"]]) {
    test(`grep ${mode} ${flags.join(" ")} skips input with only empty pattern files`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      await writeFuseFile(fs, "/patterns", new Uint8Array());
      await writeFuseFile(fs, "/also-empty", new Uint8Array());
      await writeFuseFile(fs, "/data", Buffer.from("hit\nmiss\n"));
      const stdin: ByteSource = { [Symbol.asyncIterator]() { assert.fail("must not read search stdin"); } };
      // Reading /data would exceed this limit even when output is suppressed.
      const command = createGrepCommand({ maxFileBytes: 1 });
      for (const operands of [[], ["data"], ["missing"], ["data", "missing"]]) {
        assert.deepEqual(await run(command, fs, [mode, ...flags, "-f", "patterns", "-f", "also-empty", ...operands], stdin), {
          exitCode: 1, stdout: "", stderr: "",
        });
      }
    });
  }

  test(`grep ${mode} preserves inversion, file listing and refreshed patterns`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/data", Buffer.from("hit\nmiss\n\n"));
    await writeFuseFile(fs, "/empty", new Uint8Array());
    const command = createGrepCommand();
    for (const [pattern, count] of [["hit\n", "1\n"], ["", ""], ["\n", "3\n"], ["absent\n", "0\n"]] as const) {
      await writeFuseFile(fs, "/patterns", Buffer.from(pattern));
      assert.deepEqual(await run(command, fs, [mode, "-c", "-f", "patterns", "data"]), {
        exitCode: pattern === "hit\n" || pattern === "\n" ? 0 : 1, stdout: count, stderr: "",
      });
    }
    await writeFuseFile(fs, "/patterns", new Uint8Array());
    for (const [flags, stdout, exitCode] of [
      [["-v"], "hit\nmiss\n\n", 0],
      [["-vcx"], "3\n", 0],
      [["-vcw"], "3\n", 0],
      [["-vcm1"], "1\n", 0],
      [["-vc", "-m0"], "", 1],
      [["-L"], "data\n", 1],
      [["-cLZ"], "data\0", 1],
      [["-vL"], "", 0],
      [["-c", "-e", "absent"], "0\n", 1],
      [["-c", "-e", "hit"], "1\n", 0],
      [["-c", "-e", ""], "3\n", 0],
      [["-vc", "-e", ""], "", 1],
      [["-vcx", "-e", ""], "2\n", 0],
    ] as const) {
      assert.deepEqual(await run(command, fs, [mode, ...flags, "-f", "patterns", "data"]), {
        exitCode, stdout, stderr: "",
      }, flags.join(" "));
    }
    assert.deepEqual(await run(command, fs, [mode, "-vL", "-f", "patterns", "empty"]), {
      exitCode: 1, stdout: "empty\n", stderr: "",
    });
    for (const flags of [["-L"], ["-v"], ["-f", "missing-patterns"]]) {
      const result = await run(command, fs, [mode, ...flags, "-f", "patterns", "missing"]);
      assert.equal(result.exitCode, 2);
      assert.equal(result.stdout, "");
      assert.match(result.stderr, /missing/u);
    }
    if (mode !== "-F") {
      const result = await run(command, fs, [mode, "-e", "[", "-f", "patterns", "data"]);
      assert.equal(result.exitCode, 2);
      assert.equal(result.stdout, "");
      assert.notEqual(result.stderr, "");
    }
  });
}
