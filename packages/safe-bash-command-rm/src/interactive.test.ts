import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, type FuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createRmCommand } from "./index.js";

async function run(fs: FuseFileSystem, values: readonly string[], stdin = "") {
  const args = createCommandArguments(values);
  const stderr: Uint8Array[] = [];
  const result = await createRmCommand().execute({
    command: "rm", args: args.args, argumentValues: args, fs, cwd: "/", env: {},
    signal: new AbortController().signal, stdin: toByteSource(stdin),
    stdout: { async write() {} }, stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
  });
  return { ...result, stderr: Buffer.concat(stderr).toString() };
}

for (const flags of [["-fI"], ["-f", "-I"], ["--force", "--interactive=once"], ["-f", "--interactive=o"], ["-f", "--interactive=on"]]) {
  test(`rm ${flags.join(" ")} reports missing files and continues without prompting below four operands`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy?.());
    for (const name of ["one", "two"]) await writeFuseFile(fs, `/${name}`, Buffer.from("remove"));
    const result = await run(fs, [...flags, "one", "missing", "two"]);
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /missing/u);
    assert.doesNotMatch(result.stderr, /\?/u);
    for (const name of ["one", "two"]) await assert.rejects(statFusePath(fs, `/${name}`), { code: "ENOENT" });
  });

  test(`rm ${flags.join(" ")} requires an operand after overriding force`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy?.());
    const result = await run(fs, flags);
    assert.notEqual(result.exitCode, 0);
    assert.match(result.stderr, /missing operand/u);
  });
}

for (const flags of [["-fI"], ["--force", "--interactive=once"]]) {
  for (const answer of ["y", "n"]) test(`rm ${flags.join(" ")} prompts once for four operands with answer ${answer}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy?.());
    const names = ["one", "two", "three"];
    for (const name of names) await writeFuseFile(fs, `/${name}`, Buffer.from("remove"));
    const result = await run(fs, [...flags, "one", "missing", "two", "three"], `${answer}\n`);
    assert.equal(result.exitCode, answer === "y" ? 1 : 0);
    assert.equal(result.stderr.split("?").length - 1, 1);
    assert.match(result.stderr, /remove 4 arguments\?/u);
    if (answer === "y") {
      assert.match(result.stderr, /missing/u);
      for (const name of names) await assert.rejects(statFusePath(fs, `/${name}`), { code: "ENOENT" });
    } else {
      assert.doesNotMatch(result.stderr, /missing/u);
      for (const name of names) assert.equal((await statFusePath(fs, `/${name}`)).type, "file");
    }
  });

  for (const answer of ["y", "n"]) test(`rm -r ${flags.join(" ")} prompts once below four operands with answer ${answer}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy?.());
    await mkdirFusePath(fs, "/tree");
    await writeFuseFile(fs, "/tree/file", Buffer.from("remove"));
    const result = await run(fs, ["-r", ...flags, "missing", "tree"], `${answer}\n`);
    assert.equal(result.exitCode, answer === "y" ? 1 : 0);
    assert.equal(result.stderr.split("?").length - 1, 1);
    assert.match(result.stderr, /remove 2 arguments recursively\?/u);
    if (answer === "y") {
      assert.match(result.stderr, /missing/u);
      await assert.rejects(statFusePath(fs, "/tree"), { code: "ENOENT" });
    } else {
      assert.doesNotMatch(result.stderr, /missing/u);
      assert.equal((await statFusePath(fs, "/tree/file")).type, "file");
    }
  });
}

for (const flags of [["-If"], ["--interactive=once", "--force"], ["-if"], ["-f", "--interactive=never"]]) {
  test(`rm ${flags.join(" ")} retains force without prompting`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy?.());
    await writeFuseFile(fs, "/one", Buffer.from("remove"));
    assert.deepEqual(await run(fs, [...flags, "one", "missing", "absent", "gone"]), { exitCode: 0, stderr: "" });
    await assert.rejects(statFusePath(fs, "/one"), { code: "ENOENT" });
    assert.deepEqual(await run(fs, flags), { exitCode: 0, stderr: "" });
  });
}

test("rm -fi reports missing files and still prompts for each existing file", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy?.());
  await writeFuseFile(fs, "/one", Buffer.from("keep"));
  const result = await run(fs, ["-fi", "missing", "one"], "n\n");
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /missing/u);
  assert.match(result.stderr, /remove regular file 'one'\?/u);
  assert.equal((await statFusePath(fs, "/one")).type, "file");
});
