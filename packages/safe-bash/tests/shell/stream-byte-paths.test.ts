import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell, ShellLimitError, agentCommands, createMemoryFuseFileSystem } from "../../src/index.js";

test("public stream adapters preserve malformed filename literals and variables", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(agentCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  await writeFuseFile(fs, "/�", Buffer.from("sentinel"));
  const read = t.mock.method(fs, "read", fs.read);
  for (const command of ["cat", "head -c 2", "tail -c 2", "wc -c", "paste"]) {
    for (const byte of ["ff", "fe"]) {
      for (const script of [`${command} $'/\\x${byte}'`, `file=$'/\\x${byte}'; ${command} "$file"`]) {
        const result = await shell.exec(script);
        assert.equal(result.exitCode, 1, `${script}: ${result.stdout}`);
        assert.equal(result.stdout, "", script);
        assert.ok(result.stderr.includes("ENOTSUP"), result.stderr);
      }
    }
  }
  assert.equal(read.mock.callCount(), 0);
  for (const [command, expected] of [["cat", "sentinel"], ["head -c 2", "se"], ["tail -c 2", "el"], ["wc -c", "8 /�\n"]]) {
    const result = await shell.exec(`${command} $'/\\xef\\xbf\\xbd'`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, expected);
  }
  assert.deepEqual(await readFuseFile(fs, "/�"), new TextEncoder().encode("sentinel"));
});

test("public streams keep distinct byte paths, output labels and input limits", async t => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/ff", Buffer.from("first\n"));
  await writeFuseFile(fs, "/fe", Buffer.from("last\n"));
  const lookup = fs.lookup;
  t.mock.method(fs, "lookup", (...[parent, name, options]: Parameters<typeof lookup>) => lookup(parent,
    name.length === 1 && name[0] === 255 ? Buffer.from("ff") : name.length === 1 && name[0] === 254 ? Buffer.from("fe") : name, options));
  const shell = new Shell({ fs }).use(agentCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  const result = await shell.exec("a=$'/\\xff'; b=$'/\\xfe'; cat -- \"$a\" \"$b\"; wc -c -- \"$a\" \"$b\"");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual(result.stdoutBytes, new Uint8Array(Buffer.concat([
    Buffer.from("first\nlast\n 6 /"), Buffer.from([255]), Buffer.from("\n 5 /"), Buffer.from([254]), Buffer.from("\n11 total\n"),
  ])));
  for (const command of ["head -vc2", "tail -vc2", "tail -vc2 -f --max-idle=0"]) {
    const result = await shell.exec(`${command} $'/\\xff'`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.stdoutBytes, new Uint8Array(Buffer.concat([
      Buffer.from("==> /"), Buffer.from([255]), Buffer.from(` <==\n${command.startsWith("head") ? "fi" : "t\n"}`),
    ])));
  }
  for (const command of ["cat", "head -c6", "tail -c6", "wc -c", "wc -l"]) {
    await assert.rejects(shell.exec(`${command} $'/\\xff'`, { limits: { maxInputBytes: 5 } }),
      error => error instanceof ShellLimitError && error.limit === "maxInputBytes");
  }
  const sameFile = await shell.exec("cat $'/\\xff' >> /ff");
  assert.equal(sameFile.exitCode, 1);
  assert.ok(sameFile.stderr.includes("input file is output file"));
  assert.deepEqual(await readFuseFile(fs, "/ff"), new TextEncoder().encode("first\n"));
});
