import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { standardCommands } from "../../src/index.js";
import { arraysExtension } from "../../src/shell/extensions/arrays/index.js";
import { setup } from "./helpers.js";

for (const arrays of [false, true]) {
  test(`new interpreters leave inherited GLOBIGNORE inactive (arrays=${arrays})`, async () => {
    const { fs, shell } = setup({ cwd: "/work", extensions: arrays ? [arraysExtension()] : [] });
    shell.use(standardCommands());
    await mkdirFusePath(fs, "/work");
    for (const name of ["jan.csv", "feb.csv", ".hidden.csv"]) await writeFuseFile(fs, `/work/${name}`, new Uint8Array());
    try {
      // Recorded GNU Bash 5.2 behavior: importing is not an assignment.
      const result = await shell.exec(`export GLOBIGNORE=jan.csv
bash -c 'echo "$GLOBIGNORE"; echo *.csv; GLOBIGNORE=$GLOBIGNORE; echo *.csv; unset GLOBIGNORE; echo *.csv'
(echo *.csv)
echo *.csv`);
      assert.equal(result.exitCode, 0);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, "jan.csv\nfeb.csv jan.csv\n.hidden.csv feb.csv\nfeb.csv jan.csv\n.hidden.csv feb.csv\n.hidden.csv feb.csv\n");
    } finally { await shell.dispose(); }
  });
}

for (const recursive of [false, true]) {
  test(`inherited GLOBIGNORE permits explicit dot entries (recursive=${recursive})`, async () => {
    const { fs, shell } = setup({ cwd: "/work" });
    shell.use(standardCommands());
    await mkdirFusePath(fs, "/work");
    await writeFuseFile(fs, "/work/.hidden", new Uint8Array());
    try {
      const result = await shell.exec(`export GLOBIGNORE=nomatch; bash -c 'shopt -u globskipdots; ${recursive ? "shopt -s globstar; " : ""}echo ${recursive ? "**/.*" : ".*"}; GLOBIGNORE=$GLOBIGNORE; echo ${recursive ? "**/.*" : ".*"}'`);
      assert.equal(result.exitCode, 0);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, ". .. .hidden\n.hidden\n");
    } finally { await shell.dispose(); }
  });
}

test("new interpreters do not activate byte-valued inherited GLOBIGNORE", async () => {
  const { fs, shell } = setup({ cwd: "/work" });
  shell.use(standardCommands());
  await mkdirFusePath(fs, "/work");
  for (const name of ["jan.csv", "feb.csv", ".hidden.csv"]) await writeFuseFile(fs, `/work/${name}`, new Uint8Array());
  try {
    const result = await shell.exec("export GLOBIGNORE=$'jan.csv:\\xff'; bash -c 'echo *.csv; GLOBIGNORE=$GLOBIGNORE; echo *.csv'");
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "feb.csv jan.csv\n.hidden.csv feb.csv\n");
  } finally { await shell.dispose(); }
});

test("sessions preserve inactive and assigned GLOBIGNORE across executions", async () => {
  const { fs, shell } = setup({ cwd: "/work", env: { GLOBIGNORE: "jan.csv" } });
  shell.use(standardCommands());
  await mkdirFusePath(fs, "/work");
  for (const name of ["jan.csv", "feb.csv"]) await writeFuseFile(fs, `/work/${name}`, new Uint8Array());
  try {
    const session = shell.createSession();
    for (const [source, stdout] of [
      ["echo *.csv", "feb.csv jan.csv\n"],
      ["echo *.csv", "feb.csv jan.csv\n"],
      ["GLOBIGNORE=$GLOBIGNORE; echo *.csv", "feb.csv\n"],
      ["echo *.csv", "feb.csv\n"],
      ["unset GLOBIGNORE; echo *.csv", "feb.csv jan.csv\n"],
      ["echo *.csv", "feb.csv jan.csv\n"],
    ] as const) {
      const result = await session.exec(source);
      assert.equal(result.exitCode, 0);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, stdout);
    }
  } finally { await shell.dispose(); }
});
