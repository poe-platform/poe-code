import assert from "node:assert/strict";
import { test } from "node:test";
import { BytePath, createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { shellValueFromBytes } from "safe-bash-contracts/value";
import { createGrepCommand } from "./index.js";
import { alias } from "./aliases.js";

// Recorded GNU grep 3.11 results for the byte path dFE/fFF.
for (const fixture of [
  { args: ["-nH", "hit"], suffix: ":1:hit\n" },
  { args: ["-lZ", "hit"], suffix: "\0" },
  { args: ["-Hc", "hit"], suffix: ":1\n" },
  { args: ["-nHZ", "hit"], suffix: "\0" + "1:hit\n" },
  { args: ["--color", "-1", "-nH", "hit", "--"], suffix: ":1:hit\n" },
  { args: ["hit"], output: "hit\n" },
  { args: ["-nH", "hit"], suffix: ":1:hit\n", recursive: true },
  ...(["egrep", "fgrep", "rgrep"] as const).map(command => ({ args: ["-lZ", "hit"], suffix: "\0", command })),
]) test(`grep raw filename: ${JSON.stringify(fixture)}`, async t => {
  const memory = createMemoryFuseFileSystem();
  t.after(() => memory.destroy());
  await mkdirFusePath(memory, "/work/raw-dir", { recursive: true });
  await writeFuseFile(memory, "/work/raw-dir/raw-file", Buffer.from("hit\n"));
  const names = new Map([["raw-dir", Buffer.from([100, 254])], ["raw-file", Buffer.from([102, 255])]]);
  const fs = { ...memory,
    async lookup(parent: Parameters<typeof memory.lookup>[0], name: Uint8Array, options?: Parameters<typeof memory.lookup>[2]) {
      const original = [...names].find(([, bytes]) => Buffer.from(name).equals(bytes))?.[0];
      return memory.lookup(parent, original ? Buffer.from(original) : name, options);
    },
    async readdir(...args: Parameters<typeof memory.readdir>) {
      const page = await memory.readdir(...args);
      return { ...page, entries: page.entries.map(entry => ({ ...entry, name: names.get(Buffer.from(entry.name).toString()) ?? entry.name })) };
    },
  };
  const path = Buffer.from("ZP4vZv8=", "base64");
  const absolute = new BytePath(Buffer.concat([Buffer.from("/work/"), path]));
  assert.deepEqual(Buffer.from(await readFuseFile(fs, absolute)), Buffer.from("hit\n"));
  const values = createCommandArguments([...("recursive" in fixture ? ["-r"] : []), ...fixture.args,
    shellValueFromBytes("recursive" in fixture ? path.subarray(0, 2) : path)]);
  const before = values.values.map((_, index) => values.bytes(index));
  const grep = createGrepCommand();
  const command = "command" in fixture ? alias(fixture.command, grep) : grep;
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const result = await command.execute({
    command: command.name, args: values.args, argumentValues: values, cwd: "/work", env: {}, fs,
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
  });
  assert.equal(Buffer.concat(stderr).toString(), "");
  assert.equal(result.exitCode, 0);
  assert.deepEqual(Buffer.concat(stdout), "output" in fixture ? Buffer.from(fixture.output!) : Buffer.concat([path, Buffer.from(fixture.suffix!)]));
  assert.deepEqual(values.values.map((_, index) => values.bytes(index)), before);
  assert.deepEqual(Buffer.from(await readFuseFile(fs, absolute)), Buffer.from("hit\n"));
});

test("grep preserves Unicode filenames and missing-file diagnostics", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const name = "é-🦀-�-\ufeff";
  await writeFuseFile(fs, `/${name}`, Buffer.from("hit\n"));
  const values = createCommandArguments(["-nH", "hit", shellValueFromBytes(Buffer.from(name)), "missing"]);
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const result = await createGrepCommand().execute({
    command: "grep", args: values.args, argumentValues: values, cwd: "/", env: {}, fs,
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
  });
  assert.equal(result.exitCode, 2);
  assert.deepEqual(Buffer.concat(stdout), Buffer.from(`${name}:1:hit\n`));
  assert.match(Buffer.concat(stderr).toString(), /ENOENT.*missing/u);
  assert.deepEqual(Buffer.from(await readFuseFile(fs, `/${name}`)), Buffer.from("hit\n"));
});

for (const flags of [[], ["-Hn"]]) test(`grep accepts a byte-valued stdin operand ${flags}`, async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const values = createCommandArguments([...flags, "hit", shellValueFromBytes(Buffer.from("-"))]);
  const stdout: Uint8Array[] = [];
  const result = await createGrepCommand().execute({
    command: "grep", args: values.args, argumentValues: values, cwd: "/", env: {}, fs,
    stdin: toByteSource("hit\n"), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
    stderr: { async write() { assert.fail("unexpected diagnostic"); } },
  });
  assert.equal(result.exitCode, 0);
  assert.equal(Buffer.concat(stdout).toString(), flags.length ? "(standard input):1:hit\n" : "hit\n");
});
