import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs";
import {BytePath} from "@poe-code/safe-fs/contracts";
import {mkdirFusePath, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/runtime-core";
import {createRustWasmBash} from "./index.js";

const names = [
  ["raw bytes", Buffer.from("64fe2f66ff", "hex")],
  ["Unicode", Buffer.from("dé/f文")],
  ["literal private-use characters", Buffer.from("d\ue0fe/f\ue0ff")],
];

async function fixture(path, content) {
  const memory = createMemoryFuseFileSystem();
  await mkdirFusePath(memory, "/workspace/directory", {recursive: true});
  await writeFuseFile(memory, "/workspace/directory/file", Buffer.from(content));
  const slash = path.indexOf(47);
  const mapping = new Map([["directory", path.subarray(0, slash)], ["file", path.subarray(slash + 1)]]);
  // The memory provider owns all data and handles; only directory-entry names
  // are mapped so the public host-provider route sees exact filename bytes.
  const fs = {...memory,
    async lookup(parent, name, options) {
      const mapped = [...mapping].find(([, bytes]) => Buffer.from(name).equals(bytes))?.[0];
      return memory.lookup(parent, mapped ? Buffer.from(mapped) : name, options);
    },
    async readdir(...args) {
      const page = await memory.readdir(...args);
      return {...page, entries: page.entries.map(entry => ({
        ...entry, name: mapping.get(Buffer.from(entry.name).toString()) ?? entry.name,
      }))};
    },
  };
  const fullPath = new BytePath(Buffer.concat([Buffer.from("/workspace/"), path]));
  assert.deepEqual(Buffer.from(await readFuseFile(fs, fullPath)), Buffer.from(content));
  const shell = await createRustWasmBash({fs, deviceView: "provided", forceNative: true,
    cwd: "/workspace", env: {LC_ALL: "C", PATH: ""}});
  return {memory, fs, fullPath, shell};
}

// Recorded GNU grep 3.11 output bytes; no host commands are used as an oracle.
for (const [name, path] of names) {
  const operand = "$'" + [...path].map(byte => "\\" + byte.toString(8).padStart(3, "0")).join("") + "'";
  const directory = operand.slice(0, operand.indexOf("\\057")) + "'";
  for (const [flags, target, prefix, suffix] of [
    ["-nH", operand, "", ":1:hit\n"],
    ["-oH", operand, "", ":hit\n"],
    ["-rnH", directory, "", ":1:hit\n"],
    ["-rnH", ".", "./", ":1:hit\n"],
    ["-nHZ", operand, "", "\0" + "1:hit\n"],
    ["--line-buffered -nH", operand, "", ":1:hit\n"],
    ["-lZ", operand, "", "\0"],
    ["-cH", operand, "", ":1\n"],
  ]) {
    test(`grep aliases preserve ${name}: ${flags} ${target}`, async () => {
      const {memory, fs, fullPath, shell} = await fixture(path, "hit\n");
      try {
        for (const command of ["grep", "egrep", "fgrep", "rgrep"]) {
          assert.equal(shell.forceNative, true);
          assert.equal(shell.companionFactory, null);
          assert.equal(shell._companion, null);
          const script = `${command} ${flags} hit ${target}`;
          const result = await shell.exec(script);
          assert.equal(result.exitCode, 0, script);
          assert.deepEqual(Buffer.from(result.stderrBytes), Buffer.alloc(0), script);
          assert.deepEqual(Buffer.from(result.stdoutBytes),
            Buffer.concat([Buffer.from(prefix), path, Buffer.from(suffix)]), script);
          assert.equal(shell._companion, null);
        }
        assert.deepEqual(Buffer.from(await readFuseFile(fs, fullPath)), Buffer.from("hit\n"));
      } finally {await shell.dispose(); await memory.destroy();}
    });
  }

  test(`grep context preserves ${name} before and after matches`, async () => {
    const {memory, shell} = await fixture(path, "before\nhit\nafter\n");
    try {
      for (const command of ["grep", "egrep", "fgrep", "rgrep"]) {
        const result = await shell.exec(`${command} -nHb -C1 hit ${operand}`);
        assert.equal(result.exitCode, 0);
        assert.deepEqual(Buffer.from(result.stderrBytes), Buffer.alloc(0));
        assert.deepEqual(Buffer.from(result.stdoutBytes), Buffer.concat([
          path, Buffer.from("-1-0-before\n"), path, Buffer.from(":2:7:hit\n"), path, Buffer.from("-3-11-after\n"),
        ]));
        assert.equal(shell._companion, null);
      }
    } finally {await shell.dispose(); await memory.destroy();}
  });

  test(`rg controls preserve ${name}`, async () => {
    const {memory, shell} = await fixture(path, "hit\n");
    try {
      for (const [flags, target, suffix] of [
        ["-nH", operand, ":1:hit\n"], ["-oH", operand, ":hit\n"],
        ["-nH", directory, ":1:hit\n"], ["-nH", "", ":1:hit\n"],
        ["-l0", operand, "\0"], ["-cH", operand, ":1\n"],
      ]) {
        const script = `rg ${flags} hit ${target}`;
        const result = await shell.exec(script);
        assert.equal(result.exitCode, 0, script);
        assert.deepEqual(Buffer.from(result.stderrBytes), Buffer.alloc(0), script);
        assert.deepEqual(Buffer.from(result.stdoutBytes), Buffer.concat([path, Buffer.from(suffix)]), script);
        assert.equal(shell._companion, null);
      }
    } finally {await shell.dispose(); await memory.destroy();}
  });

  test(`grep output limits count original ${name} bytes`, async () => {
    const {memory, shell} = await fixture(path, "hit\n");
    try {
      const expected = Buffer.concat([path, Buffer.from(":1:hit\n")]);
      const script = `grep -nH hit ${operand}`;
      await assert.rejects(shell.exec(script, {limits: {maxOutputBytes: expected.length - 1}}),
        {limit: "maxOutputBytes"});
      const result = await shell.exec(script, {limits: {maxOutputBytes: expected.length}});
      assert.equal(result.exitCode, 0);
      assert.deepEqual(Buffer.from(result.stderrBytes), Buffer.alloc(0));
      assert.deepEqual(Buffer.from(result.stdoutBytes), expected);
      assert.equal(shell._companion, null);
    } finally {await shell.dispose(); await memory.destroy();}
  });
}
