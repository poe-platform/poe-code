import assert from "node:assert/strict";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource, type CommandDefinition } from "safe-bash-contracts";
import { createCmpCommand } from "safe-bash-command-cmp";
import { createZcmpCommand } from "./index.js";

async function compare(args: string[], command: CommandDefinition = createZcmpCommand(), oneByteReads = false) {
  const core = createMemoryFuseFileSystem();
  let stdout = "", stderr = "", reads = 0, stages = 0;
  try {
    for (const [name, bytes] of Object.entries({
      good: Buffer.from("hit\n"), other: Buffer.from("hot\n"),
      "good.gz": gzipSync("hit\n"), "orphan.gz": gzipSync("hit\n"),
    })) await writeFuseFile(core, `/${name}`, bytes);
    const fs = { ...core,
      async read(...args: Parameters<typeof core.read>) {
        reads++;
        if (oneByteReads) args[3] = Math.min(args[3], 1);
        return core.read(...args);
      },
      async createAnonymous(...args: Parameters<NonNullable<typeof core.createAnonymous>>) {
        stages++;
        return core.createAnonymous!(...args);
      },
    };
    const carrier = createCommandArguments(args);
    const result = await command.execute({
      command: command.name, args: carrier.args, argumentValues: carrier, fs, cwd: "/", env: {},
      stdin: toByteSource(""), signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    return { exitCode: result.exitCode, stdout, stderr, reads, stages };
  } finally { await core.destroy(); }
}

// Recorded GNU gzip 1.12 behavior: the wrapper opens explicit files before
// invoking cmp, so comparison silence and a zero count cannot hide failures.
for (const options of [["-s"], ["--silent"], ["--quiet"], ["-s", "-n0"], []]) {
  test(`zcmp reports missing explicit inputs with ${options.join(" ") || "default options"}`, async () => {
    for (const files of [
      ["missing", "good"], ["good", "missing"],
      ["missing.gz", "good.gz"], ["good.gz", "missing.gz"],
      ["missing", "missing2"], ["missing.gz"],
    ]) {
      for (const oneByteReads of [false, true]) {
        const result = await compare([...options, ...files], undefined, oneByteReads);
        assert.equal(result.exitCode, 2);
        assert.equal(result.stdout, "");
        assert.match(result.stderr, /missing/, files.join(" "));
        assert.equal(result.reads, 0, "opening explicit inputs must not read payloads");
        assert.equal(result.stages, 0, "opening explicit inputs must not stage payloads");
      }
    }
  });
}

for (const option of ["-s", "--silent", "--quiet"]) {
  test(`zcmp preserves quiet comparisons and implicit missing inputs with ${option}`, async () => {
    for (const [files, exitCode] of [
      [["good", "good"], 0], [["good.gz", "good"], 0],
      [["good", "other"], 1], [["orphan.gz"], 2],
    ] as const) {
      const result = await compare([option, ...files]);
      assert.equal(result.exitCode, exitCode);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, "");
    }
    const result = await compare([option, "-n0", "good", "other"]);
    assert.deepEqual(result, { exitCode: 0, stdout: "", stderr: "", reads: 0, stages: 0 });
    for (const files of [["missing", "good"], ["good", "missing"]]) {
      const result = await compare([option, ...files], createCmpCommand());
      assert.equal(result.exitCode, 2);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, "");
    }
  });
}

test("zcmp rejects extra operands before opening explicit inputs in quiet mode", async () => {
  assert.deepEqual(await compare(["-s", "missing", "missing2", "extra"]), {
    exitCode: 2, stdout: "", stderr: "zcmp: extra operand 'extra'\n", reads: 0, stages: 0,
  });
});
