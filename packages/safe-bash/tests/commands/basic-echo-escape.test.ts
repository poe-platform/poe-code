import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createStandardCommands } from "../../src/commands/index.js";
import { createTimeoutCommands } from "../../src/commands/timeout/index.js";
import { CommandRegistry } from "../../src/contracts/index.js";
import { Shell } from "../../src/shell/index.js";
import { fixture } from "./helpers.js";

// Recorded GNU echo 9.4/9.10 and Bash 5.2 bytes; no native reference is run here.
for (const posix of [undefined, "", "1"]) for (const entry of [
  { script: String.raw`env echo -e '\E|\e'`, external: true },
  { script: String.raw`timeout 5 echo -e '\E|\e'`, external: true },
  { script: String.raw`find . -maxdepth 0 -exec echo -e '\E|\e' \;`, external: true },
  { script: String.raw`printf '%s\0' -e '\E|\e' | xargs -0 echo`, external: true },
  { script: String.raw`echo -e '\E|\e'`, external: false },
  { script: String.raw`shopt -s xpg_echo; echo '\E|\e'`, external: false },
]) test(`echo escape dialect: ${entry.script}, POSIXLY_CORRECT=${JSON.stringify(posix)}`, async () => {
  const fs = await fixture();
  const shell = new Shell({ fs, commands: new CommandRegistry([...createStandardCommands(), ...createTimeoutCommands()]) });
  try {
    const result = await shell.exec(`${entry.script} > /work/out`, {
      env: posix === undefined ? {} : { POSIXLY_CORRECT: posix },
    });
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdoutBytes.length, 0);
    const expected = entry.external
      ? `${posix === undefined ? "" : "2d6520"}5c457c1b0a`
      : "1b7c1b0a";
    assert.equal(Buffer.from(await readFuseFile(fs, "/work/out")).toString("hex"), expected);
  } finally { await shell.dispose(); }
});

for (const entry of [
  { script: String.raw`env echo '\E|\e'`, expected: "5c457c5c650a" },
  { script: String.raw`env echo -E '\E|\e'`, expected: "5c457c5c650a" },
  { script: String.raw`POSIXLY_CORRECT=1 env echo '\E|\e'`, expected: "5c457c1b0a" },
  { script: String.raw`POSIXLY_CORRECT=1 env echo -n '\E|\e'`, expected: "5c457c1b" },
  { script: String.raw`env echo -e '\\E|\E\cignored'`, expected: "5c457c5c45" },
  { script: String.raw`printf '\E|\e'`, expected: "1b7c1b" },
  { script: String.raw`printf '%b' '\E|\e'`, expected: "1b7c1b" },
  { script: String.raw`printf '%s' $'\E|\e'`, expected: "1b7c1b" },
]) test(`echo escape controls: ${entry.script}`, async () => {
  const fs = await fixture();
  const shell = new Shell({ fs, commands: new CommandRegistry(createStandardCommands()) });
  try {
    const result = await shell.exec(`${entry.script} > /work/out`);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdoutBytes.length, 0);
    assert.equal(Buffer.from(await readFuseFile(fs, "/work/out")).toString("hex"), entry.expected);
  } finally { await shell.dispose(); }
});
