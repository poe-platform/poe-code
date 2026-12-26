import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, statFusePath } from "@poe-code/safe-fs/runtime-core";
import { filesystemCommands } from "../../src/commands/filesystem.js";
import { Shell } from "../../src/shell/index.js";
import { fixture, run } from "./helpers.js";

const commands = filesystemCommands().filter(command => command.name === "rm");

// Recorded GNU coreutils 9.7 C-locale decisions: only an initial y/Y affirms.
for (const [answer, removed] of [
  [" y\n", false], ["\ty\n", false], ["\ry\n", false], ["\uFEFFy\n", false],
  ["y\n", true], ["Y\n", true], ["yes\n", true], ["n\n", false], ["\n", false], ["", false],
] as const) {
  test(`rm -i preserves the C-locale reply boundary: ${JSON.stringify(answer)}`, async t => {
    const fs = await fixture({ a: "NEW" });
    const shell = new Shell({ fs, cwd: "/work", env: { LC_ALL: "C" } }).register(commands[0]!);
    t.after(() => shell.dispose());
    const result = await shell.exec("rm -i a", { stdin: answer });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "rm: remove regular file 'a'? ");
    if (removed) await assert.rejects(statFusePath(fs, "/work/a"), { code: "ENOENT" });
    else assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/a")), "NEW");
  });
}

test("rm preserves reply boundaries across recursive and once prompts", async () => {
  for (const [args, answer, stderr] of [
    [["-ri", "dir"], " y\n", "rm: descend into directory 'dir'? "],
    [["-ri", "dir"], "y\n\uFEFFy\n", "rm: descend into directory 'dir'? rm: remove regular file 'dir/a'? "],
    [["-rI", "dir"], "\ty\n", "rm: remove 1 argument recursively? "],
  ] as const) {
    const fs = await fixture({ "dir/a": "NEW" });
    const result = await run("rm", args, { fs, commands, stdin: answer, env: { LC_ALL: "C" } });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, stderr);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/dir/a")), "NEW");
  }
});

test("rm uses ordered force and interactive policies with a prefixed reply", async () => {
  for (const args of [["-fi"], ["-f", "-i"], ["-if"], ["-i", "-f"]]) {
    const fs = await fixture({ a: "NEW" });
    const result = await run("rm", [...args, "a"], { fs, commands, stdin: " y\n", env: { LC_ALL: "C" } });
    assert.equal(result.exitCode, 0, result.stderr);
    if (args.at(-1)!.endsWith("i")) {
      assert.equal(result.stderr, "rm: remove regular file 'a'? ");
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/a")), "NEW");
    } else {
      assert.equal(result.stderr, "");
      await assert.rejects(statFusePath(fs, "/work/a"), { code: "ENOENT" });
    }
  }
});
