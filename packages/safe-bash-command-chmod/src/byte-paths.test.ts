import assert from "node:assert/strict";
import test from "node:test";
import { BytePath, createMemoryFuseFileSystem, type FuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { shellValueFromBytes, type ShellValue } from "safe-bash-contracts/value";
import { createChmodCommand } from "./index.js";

function fixture(): FuseFileSystem {
  const memory = createMemoryFuseFileSystem();
  // Store each component losslessly in the UTF-8 memory backend.
  const key = (name: Uint8Array) => Buffer.from(Buffer.from(name).toString("hex"));
  const fs: FuseFileSystem = { ...memory,
    lookup: (parent, name, options) => memory.lookup(parent, key(name), options),
    create: (parent, name, options) => memory.create!(parent, key(name), options),
    mkdir: (parent, name, mode, options) => memory.mkdir!(parent, key(name), mode, options),
  };
  delete fs.getpath;
  delete fs.statChild;
  delete fs.statChildren;
  return fs;
}

async function run(fs: FuseFileSystem, args: ShellValue[], env = {}) {
  const values = createCommandArguments(args);
  let stdout = "", stderr = "";
  const result = await createChmodCommand().execute({
    command: "chmod", args: values.args, argumentValues: values, cwd: "/été", env, fs,
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.deepEqual({ ...result, stdout, stderr }, { exitCode: 0, stdout: "", stderr: "" });
}

// Recorded GNU coreutils expectations: only the exact target changes to 0644;
// --reference copies 0751 from the exact reference and leaves its neighbor alone.
for (const name of [Buffer.from([120, 255]), Buffer.from([120, 254]), Buffer.from("ascii"), Buffer.from("xé")]) {
  test(`chmod preserves target and reference bytes ${name.toString("hex")}`, async t => {
    const fs = fixture();
    t.after(() => fs.destroy());
    await mkdirFusePath(fs, "/été");
    const target = new BytePath(Buffer.concat([Buffer.from("/été/"), name]));
    const raw = name.includes(255) || name.includes(254);
    if (raw) await writeFuseFile(fs, "/été/x�", Buffer.from("neighbor"), { mode: 0o600 });
    await writeFuseFile(fs, target, Buffer.from("target"), { mode: 0o640 });
    await run(fs, ["644", shellValueFromBytes(name)]);
    assert.equal((await statFusePath(fs, target)).mode! & 0o7777, 0o644);
    await run(fs, ["-w", "--", shellValueFromBytes(target.bytes())]);
    assert.equal((await statFusePath(fs, target)).mode! & 0o7777, 0o444);
    await run(fs, ["751", shellValueFromBytes(name)], { POSIXLY_CORRECT: "1" });
    await writeFuseFile(fs, "/été/copy", Buffer.from("copy"), { mode: 0o600 });
    for (const reference of [
      ["--reference", shellValueFromBytes(name)],
      [shellValueFromBytes(Buffer.concat([Buffer.from("--ref="), name]))],
    ]) {
      await run(fs, [...reference, "copy"]);
      assert.equal((await statFusePath(fs, "/été/copy")).mode! & 0o7777, 0o751);
    }
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, target)), "target");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/été/copy")), "copy");
    if (raw) {
      assert.equal((await statFusePath(fs, "/été/x�")).mode! & 0o7777, 0o600);
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/été/x�")), "neighbor");
    }
  });
}

test("chmod retains option-looking reference bytes and repeated-reference order", async t => {
  const fs = fixture();
  t.after(() => fs.destroy());
  await mkdirFusePath(fs, "/été");
  const name = Buffer.from([45, 114, 255]);
  const target = new BytePath(Buffer.concat([Buffer.from("/été/"), name]));
  await writeFuseFile(fs, target, Buffer.from("raw"), { mode: 0o751 });
  await writeFuseFile(fs, "/été/-r�", Buffer.from("neighbor"), { mode: 0o600 });
  await writeFuseFile(fs, "/été/copy", Buffer.from("copy"), { mode: 0o644 });
  await run(fs, ["--reference=-r�", "--ref", shellValueFromBytes(name), "copy"]);
  assert.equal((await statFusePath(fs, "/été/copy")).mode! & 0o7777, 0o751);
  await run(fs, ["640", "--", shellValueFromBytes(name)]);
  assert.equal((await statFusePath(fs, target)).mode! & 0o7777, 0o640);
  assert.equal((await statFusePath(fs, "/été/-r�")).mode! & 0o7777, 0o600);
});
