import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdirFusePath, readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell, agentCommands, createMemoryFuseFileSystem } from "../../src/core.js";

// Recorded GNU Bash 5.2.21 behavior with LC_ALL=C; no native shell runs in tests.
const cases = [
  ["ordinary argument", "echo ~:~/bin", "/home/me:~/bin\n"],
  ["quoted and escaped prefixes", String.raw`echo "~:~/bin" \~:~/bin ~"":~/bin`, "~:~/bin ~:~/bin ~:~/bin\n"],
  ["assignment colons", 'paths=~:~/bin; echo "$paths"', "/home/me:/home/me/bin\n"],
  ["protected home", String.raw`HOME='/home/a b*'; printf '<%s>\n' ~:~/bin`, "</home/a b*:~/bin>\n"],
  ["live home in repeated calls", 'f() { echo ~:~/bin; }; for HOME in /first /second; do f; done', "/first:~/bin\n/second:~/bin\n"],
  ["live home in repeated assignments", 'for HOME in /first /second; do paths=~/bin:/opt/bin:~; echo "$paths"; done', "/first/bin:/opt/bin:/first\n/second/bin:/opt/bin:/second\n"],
  ["later markers after unknown prefixes", 'paths=~unknown/bin:/opt/bin:~/bin:~missing:~; echo "$paths"', "~unknown/bin:/opt/bin:/home/me/bin:~missing:/home/me\n"],
  ["markers after quoted continuations", 'paths=~"":~/bin:"~":~; echo "$paths"', "~:/home/me/bin:~:/home/me\n"],
  ["literal assignment prefix", 'paths=/opt/bin:~/bin:~; echo "$paths"', "/opt/bin:/home/me/bin:/home/me\n"],
  ["ordinary literal prefix", "echo /opt/bin:~/bin", "/opt/bin:~/bin\n"],
  ["unset home before stack marker", 'unset HOME; paths=~:~0:~missing:~+; echo "$paths"', "~:/:~missing:/\n"],
] as const;

for (const [name, source, stdout] of cases) {
  test(`initial tilde before colon: ${name}`, async context => {
    const shell = new Shell({ fs: createMemoryFuseFileSystem(), env: { LC_ALL: "C", HOME: "/home/me" } }).use(agentCommands());
    context.after(() => shell.dispose());
    const result = await shell.exec(source);
    assert.equal(result.stdout, stdout);
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
  });
}

test("initial tilde before colon persists the expanded argument", async context => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  const shell = new Shell({ fs, cwd: "/work", env: { LC_ALL: "C", HOME: "/home/me" } }).use(agentCommands());
  context.after(() => shell.dispose());
  const result = await shell.exec("echo ~:~/bin > paths");
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/paths")), "/home/me:~/bin\n");
});
