import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { setup } from "./helpers.js";
import { createSha256sumCommand } from "../../src/commands/sha256sum/index.js";

test("sha256sum preserves byte operands through shell quoting and manifest redirection", async t => {
  const { shell, fs, commands } = setup({ cwd: "/" });
  t.after(() => shell.dispose());
  commands.register(createSha256sumCommand());
  await writeFuseFile(fs, "/raw", new Uint8Array());
  await writeFuseFile(fs, "/\ufffd", Buffer.from("wrong file"));
  const lookup = fs.lookup;
  t.mock.method(fs, "lookup", (...[parent, name, options]: Parameters<typeof lookup>) => lookup(parent,
    name.length === 1 && name[0] === 255 ? Buffer.from("raw") : name, options));
  const generated = await shell.exec("sha256sum $'\\377' > sums");
  assert.deepEqual({ exitCode: generated.exitCode, stdout: generated.stdout, stderr: generated.stderr },
    { exitCode: 0, stdout: "", stderr: "" });
  assert.equal(Buffer.from(await readFuseFile(fs, "/sums")).toString("latin1"),
    "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855  \xff\n");
  const checked = await shell.exec("sha256sum --check --strict sums");
  assert.deepEqual({ exitCode: checked.exitCode, stderr: checked.stderr }, { exitCode: 0, stderr: "" });
  assert.equal(Buffer.from(checked.stdoutBytes).toString("latin1"), "\xff: OK\n");
  assert.equal((await readFuseFile(fs, "/raw")).length, 0);
  assert.equal(Buffer.from(await readFuseFile(fs, "/\ufffd")).toString(), "wrong file");
});
