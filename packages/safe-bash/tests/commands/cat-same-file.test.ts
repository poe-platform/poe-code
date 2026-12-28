import { createMountFuseFileSystem, readFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { Shell, agentCommands } from "../../src/index.js";
import { fixture } from "./helpers.js";

// Recorded GNU coreutils results: aliases are harmless when no input remains.
for (const flags of ["", "-n", "-A", "-bs"]) {
  for (const [source, stdout, contents, stderr] of [
    [`cat ${flags} a > a`, "", "", ""],
    [`ln -s a sym; cat ${flags} sym > a`, "", "", ""],
    [`ln a hard; cat ${flags} hard > a`, "", "", ""],
    [`: > a; cat ${flags} a >> a`, "", "", ""],
    [`exec 3<a; head -c8 <&3; cat ${flags} <&3 >> a`, "abc\ndef\n", "abc\ndef\n", ""],
    [`cat ${flags} a >> a`, "", "abc\ndef\n", "cat: a: input file is output file\n"],
    [`exec 3<a; head -c4 <&3; cat ${flags} <&3 >> a`, "abc\n", "abc\ndef\n", "cat: -: input file is output file\n"],
    [`cat ${flags} b a > a`, "", flags === "-n" || flags === "-bs" ? "     1\tx\n" : flags === "-A" ? "x$\n" : "x\n", "cat: a: input file is output file\n"],
  ] as const) {
    test(`cat at end of input: ${source}`, async t => {
      const fs = await fixture({ a: "abc\ndef\n", b: "x\n" });
      const shell = new Shell({ fs, cwd: "/work" }).use(agentCommands());
      t.after(() => shell.dispose());
      const result = await shell.exec(source);
      assert.equal(result.exitCode, stderr ? 1 : 0);
      assert.equal(result.stdout, stdout);
      assert.equal(result.stderr, stderr);
      assert.equal(Buffer.from(await readFuseFile(fs, "/work/a")).toString(), contents);
    });
  }
}

for (const redirect of [">", ">>"]) {
  test(`cat copies to an unrelated ${redirect} target`, async t => {
    const fs = await fixture({ a: "abc\ndef\n", b: "x\n" });
    const shell = new Shell({ fs, cwd: "/work" }).use(agentCommands());
    t.after(() => shell.dispose());
    const result = await shell.exec(`cat a ${redirect} b`);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    assert.equal(Buffer.from(await readFuseFile(fs, "/work/b")).toString(), `${redirect === ">>" ? "x\n" : ""}abc\ndef\n`);
  });
}


test("cat skips its output operand and continues copying other files", async () => {
  const shell = new Shell({ fs: (await fixture()), cwd: "/work" }).use(agentCommands());
  const result = await shell.exec('echo x > f; cat f >> f; echo "st=$?"; cat f; echo y > g; cat f g > g; echo "st=$?"; cat g');
  assert.equal(result.stdout, "st=1\nx\nst=1\nx\n");
  assert.equal(result.stderr, "cat: f: input file is output file\ncat: g: input file is output file\n");
  assert.equal(result.exitCode, 0);
});

for (const flags of ["", "-n"]) {
  test(`cat ${flags} detects symlink and hard-link aliases`, async () => {
    const shell = new Shell({ fs: (await fixture({ f: "x\n" })), cwd: "/work" }).use(agentCommands());
    const result = await shell.exec(`ln -s f sym; ln f hard; cat ${flags} sym hard ./f >> f; echo "st=$?"; cat f`);
    assert.equal(result.stdout, "st=1\nx\n");
    assert.equal(result.stderr, "cat: sym: input file is output file\ncat: hard: input file is output file\ncat: ./f: input file is output file\n");
    assert.equal(result.exitCode, 0);
  });
}

test("cat refuses stdin that is also its output without looping", () => {
  const source = new URL("../../src/index.ts", import.meta.url).href;
  const helpers = new URL("./helpers.ts", import.meta.url).href;
  const result = spawnSync(process.execPath, ["--import", "tsx", "--conditions=poe-code-source", "--input-type=module", "-e", `
    import { Shell, agentCommands } from ${JSON.stringify(source)};
    import { fixture } from ${JSON.stringify(helpers)};
    const shell = new Shell({ fs: (await fixture()), cwd: "/work" }).use(agentCommands());
    const result = await shell.exec('echo hi > g; cat < g >> g; echo "st=$?"; cat - < g >> g; echo "st=$?"; cat /dev/stdin < g >> g; echo "st=$?"; cat /dev/fd/0 < g >> g; echo "st=$?"; cat g');
    process.stdout.write(JSON.stringify({ stdout: result.stdout, stderr: result.stderr, exitCode: result.exitCode }));
  `], { encoding: "utf8", timeout: 10_000, maxBuffer: 1024 * 1024 });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), {
    stdout: "st=1\nst=1\nst=1\nst=1\nhi\n",
    stderr: "cat: -: input file is output file\ncat: -: input file is output file\ncat: /dev/stdin: input file is output file\ncat: /dev/fd/0: input file is output file\n",
    exitCode: 0,
  });
});

for (const source of [
  "exec 3>>f; umask 077; cat f >&3",
  "exec 3>>f; (cat f >&3)",
  "exec 3>>f; copy() { cat f >&3; }; copy",
]) {
  test(`cat compares retained output across filesystem scopes: ${source}`, async t => {
    const fs = await fixture({ f: "kept\n" });
    const shell = new Shell({ fs: fs, cwd: "/work" }).use(agentCommands());
    t.after(() => shell.dispose());
    const result = await shell.exec(source);
    assert.equal(result.exitCode, 1, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "cat: f: input file is output file\n");
    assert.equal(Buffer.from(await readFuseFile(fs, "/work/f")).toString(), "kept\n");
  });
}

test("cat detects a mounted alias of its retained output", async t => {
  const fs = await fixture({ f: "kept\n" });
  const mounted = createMountFuseFileSystem([
    { path: "/", core: fs, readOnly: false },
    { path: "/alias", core: fs, readOnly: false },
  ]);
  const shell = new Shell({ fs: mounted, cwd: "/work" }).use(agentCommands());
  t.after(async () => { await shell.dispose(); await mounted.destroy(); });
  const result = await shell.exec("cat /alias/work/f >>f");
  assert.equal(result.exitCode, 1, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "cat: /alias/work/f: input file is output file\n");
  assert.equal(Buffer.from(await readFuseFile(fs, "/work/f")).toString(), "kept\n");
});
