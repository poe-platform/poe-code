import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/core";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { planOperands } from "./files.js";
import { runOperand } from "./operand.js";
import { createOptionsParser, formats, profiles } from "./options.js";
import { DecodedBudget } from "./stream.js";
import { evalSyncCompression } from "./sync.js";

const parse = createOptionsParser([...profiles, { ...formats.xz, format: "xz", names: ["xz", "unxz", "xzcat"] }]);
const modes = [
  { args: ["-td"], testing: false },
  { args: ["-dt"], testing: true },
  { args: ["--test", "--decompress"], testing: false },
  { args: ["--decompress", "--test"], testing: true },
];

// bzip2 1.0.8 assigns one opMode; XZ documents that the last operation wins.
for (const command of ["bzip2", "xz"]) {
  for (const { args, testing } of modes) {
    test(`${command} selects the last operation: ${args.join(" ")}`, () => {
      const options = parse(command, [...args, "archive"]);
      assert.equal(options.decompress, true);
      assert.equal(options.test, testing);
    });
  }
}

test("operation selection preserves alias defaults and other format policies", () => {
  for (const [command, decompress, stdout] of [
    ["bzip2", false, false], ["bunzip2", true, false], ["bzcat", true, true],
    ["xz", false, false], ["unxz", true, false], ["xzcat", true, true],
  ] as const) {
    const options = parse(command, []);
    assert.equal(options.decompress, decompress, command);
    assert.equal(options.stdout, stdout, command);
    assert.equal(options.test, false, command);
  }
  for (const command of ["gzip", "zstd"]) assert.equal(parse(command, ["-td"]).test, true);
});

const plain = Buffer.from("archive member\n");
const archive = evalSyncCompression("bzip2", plain, ["-c"])!;

for (const { args, testing } of modes) {
  test(`bzip2 ${args.join(" ")} ${testing ? "retains the archive without output" : "publishes decoded output and removes the archive"}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/archive.bz2", archive);
    const context: CommandContext = {
      command: "bzip2", args, cwd: "/", env: {}, fs, stdin: toByteSource(""),
      stdout: { async write() { assert.fail("unexpected stdout"); } },
      stderr: { async write() {} }, signal: new AbortController().signal,
    };
    const options = parse("bzip2", [...args, "/archive.bz2"]);
    const [plan] = await planOperands(context, options);
    assert.equal(await runOperand(context, plan!, options, new DecodedBudget()), false);
    if (testing) {
      assert.deepEqual(await readFuseFile(fs, "/archive.bz2"), archive);
      await assert.rejects(statFusePath(fs, "/archive"), { code: "ENOENT" });
    } else {
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/archive")), plain);
      await assert.rejects(statFusePath(fs, "/archive.bz2"), { code: "ENOENT" });
    }
  });
}

test("bzip2 selected decompression keeps the cumulative decoded budget and transactional output", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  for (const name of ["first", "second"]) await writeFuseFile(fs, `/${name}.bz2`, archive);
  await writeFuseFile(fs, "/second", Buffer.from("existing output"));
  const args = ["-tdf", "/first.bz2", "/second.bz2"];
  const context: CommandContext = {
    command: "bzip2", args, cwd: "/", env: {}, fs, stdin: toByteSource(""),
    stdout: { async write() { assert.fail("unexpected stdout"); } },
    stderr: { async write() {} }, signal: new AbortController().signal,
  };
  const options = parse("bzip2", args);
  const plans = await planOperands(context, options);
  t.after(async () => { for (const plan of plans) await plan.release(); });
  const budget = new DecodedBudget(plain.length * 2 - 1);
  assert.equal(await runOperand(context, plans[0]!, options, budget), false);
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/first")), plain);
  await assert.rejects(statFusePath(fs, "/first.bz2"), { code: "ENOENT" });
  await assert.rejects(runOperand(context, plans[1]!, options, budget), { code: "EFBIG" });
  assert.equal(budget.exceeded, true);
  assert.deepEqual(await readFuseFile(fs, "/second.bz2"), archive);
  assert.equal(Buffer.from(await readFuseFile(fs, "/second")).toString(), "existing output");
});
