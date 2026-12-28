import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, setattrFusePath } from "@poe-code/safe-fs/runtime-core";
import { Shell, standardCommands } from "../../src/index.js";
import { streamCommands } from "../../src/commands/streams.js";
import { fixture, run } from "./helpers.js";

// Recorded GNU coreutils 9.4 results: ordinary zero counts open operands and
// print headers without reading; negative zero still reads. No native process.
const headers = "==> directory <==\n\n==> a <==\n";
for (const count of ["-n0", "-c0", "-n+0", "-c+0"]) {
  for (const mode of ["-v", "-q"]) test(`head ${count} ${mode} accepts directories without reading`, async () => {
    const fs = await fixture({ a: "a1\na2\n" });
    await mkdirFusePath(fs, "/work/directory");
    const result = await run("head", [count, mode, "directory", "a"], { fs, commands: streamCommands() });
    assert.equal(result.stdout, mode === "-v" ? headers : "");
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
  });

  test(`head ${count} retains piped and file stdin`, async t => {
    const shell = new Shell({ fs: await fixture({ a: "a1\na2\n" }), cwd: "/work" }).use(standardCommands());
    t.after(() => shell.dispose());
    for (const [script, stdout] of [
      [`printf abc | { head ${count}; cat; }`, "abc"],
      [`{ head ${count}; cat; } < a`, "a1\na2\n"],
    ] as const) {
      const result = await shell.exec(script);
      assert.equal(result.stdout, stdout);
      assert.equal(result.stderr, "");
      assert.equal(result.exitCode, 0);
    }
  });

  test(`head ${count} still rejects missing and unreadable operands before headers`, async () => {
    const fs = await fixture({ a: "a1\na2\n", denied: "private\n" });
    await setattrFusePath(fs, "/work/denied", { mode: 0 });
    const result = await run("head", [count, "-v", "missing", "denied", "a"], { fs, commands: streamCommands() });
    assert.equal(result.stdout, "==> a <==\n");
    assert.match(result.stderr, /ENOENT/);
    assert.match(result.stderr, /EACCES/);
    assert.equal(result.exitCode, 1);
  });
}

for (const [args, stdout, exitCode] of [
  [["-n1", "-n0", "-v"], headers, 0],
  [["-c1", "-n0"], headers, 0],
  [["-n1", "-c0", "-q", "-v"], headers, 0],
  [["-n0", "-v", "-q"], "", 0],
  [["-n0", "-n1", "-v"], `${headers}a1\n`, 1],
  [["-c0", "-c1", "-v"], `${headers}a`, 1],
  [["-n", "-0", "-v"], `${headers}a1\na2\n`, 1],
  [["-c", "-0", "-v"], `${headers}a1\na2\n`, 1],
] as const) test(`head preserves count signs and option ordering: ${args.join(" ")}`, async () => {
  const fs = await fixture({ a: "a1\na2\n" });
  await mkdirFusePath(fs, "/work/directory");
  const result = await run("head", [...args, "directory", "a"], { fs, commands: streamCommands() });
  assert.equal(result.stdout, stdout);
  assert.equal(result.exitCode, exitCode);
  if (exitCode) assert.match(result.stderr, /EISDIR/);
  else assert.equal(result.stderr, "");
});

test("head reads successive positive counts from repeated stdin operands", async t => {
  const shell = new Shell({ fs: await fixture() }).use(standardCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("printf abcdef | head -c2 - -");
  assert.equal(result.stdout, "==> standard input <==\nab\n==> standard input <==\ncd");
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
});
