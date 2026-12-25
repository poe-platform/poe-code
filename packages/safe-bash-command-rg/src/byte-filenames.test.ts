import assert from "node:assert/strict";
import { test } from "node:test";
import { BytePath, createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, shellValueFromBytes, toByteSource } from "safe-bash-contracts";
import { createRgCommand } from "./index.js";
import { parse } from "./options.js";

// ripgrep 14.1.1 documented JSON contract: Unix filename bytes survive text output;
// JSON uses {bytes: base64} for paths that are not UTF-8.
for (const mode of ["--json", "--files", "-l", "-c", "-n"]) {
  test(`rg preserves native filename bytes with ${mode}`, async () => {
    const memory = createMemoryFuseFileSystem();
    await mkdirFusePath(memory, "/files/raw-dir", { recursive: true });
    await writeFuseFile(memory, "/files/raw-dir/raw-file", Buffer.from("hit\n"));
    await writeFuseFile(memory, "/files/é", Buffer.from("hit\n"));
    const names = new Map([["raw-dir", Buffer.from([100, 255])], ["raw-file", Buffer.from([102, 254])]]);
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
    const values = createCommandArguments(mode === "--files" ? [mode, "/files"] : [mode, "-g", "*", "hit", "/files"]);
    const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
    const result = await createRgCommand(mode === "--files" ? { maxOutputBytes: 23 } : {}).execute({ command: "rg", args: values.args, argumentValues: values,
      cwd: "/", env: {}, fs, stdin: toByteSource(""), signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
    });
    assert.equal(Buffer.concat(stderr).toString(), "");
    assert.equal(result.exitCode, 0);
    assert.deepEqual(Buffer.from(await readFuseFile(memory, "/files/raw-dir/raw-file")), Buffer.from("hit\n"));
    const path = Buffer.from([47, 102, 105, 108, 101, 115, 47, 100, 255, 47, 102, 254]);
    if (mode === "--json") {
      const events = Buffer.concat(stdout).toString().trim().split("\n").map(line => JSON.parse(line));
      assert.deepEqual(events.filter(event => event.type === "match").map(event => event.data.path), [{ bytes: path.toString("base64") }, { text: "/files/é" }]);
      for (const type of ["begin", "end"]) assert.deepEqual(events.find(event => event.type === type).data.path, { bytes: path.toString("base64") });
    } else {
      const suffix = mode === "-c" ? ":1\n" : mode === "-n" ? ":1:hit\n" : "\n";
      assert.deepEqual(Buffer.concat(stdout), Buffer.concat([path, Buffer.from(suffix + "/files/é" + suffix)]));
    }
  });
}

test("native path encoding distinguishes malformed bytes from Unicode replacement characters", async () => {
  const { pathText, pathBytes } = await import("./paths.js");
  for (const bytes of [Uint8Array.from({ length: 255 }, (_, index) => index + 1), Buffer.from("é/🦀/�/\ufeff"), Uint8Array.of(237, 179, 191, 255)]) {
    assert.deepEqual(pathBytes(pathText(bytes)), Uint8Array.from(bytes));
  }
});

// Recorded ripgrep 14.1.1 outputs for d\xfe/f\xff containing "hit\n".
const rawFile = Buffer.from("ZP4vZv8=", "base64");
const rawDirectory = rawFile.subarray(0, 2);
for (const fixture of [
  { name: "explicit file with line numbers", args: ["-nH", "hit", rawFile], output: "ZP4vZv86MTpoaXQK" },
  { name: "explicit file with NUL separator", args: ["-l0", "hit", rawFile], output: "ZP4vZv8A" },
  { name: "explicit directory", args: ["-nH", "hit", rawDirectory], output: "ZP4vZv86MTpoaXQK" },
  { name: "operand before explicit pattern", args: [rawFile, "-nH", "-e", "hit"], output: "ZP4vZv86MTpoaXQK" },
  { name: "operand after option terminator", args: ["-nH", "hit", "--", rawFile], output: "ZP4vZv86MTpoaXQK" },
  { name: "file listing", args: ["--files", "-0", rawDirectory], output: "ZP4vZv8A" },
  { name: "config pattern", args: [rawFile], config: "-nH\n-e\nhit\n", output: "ZP4vZv86MTpoaXQK" },
  { name: "Unicode operand", args: ["-nH", "hit", Buffer.from("é/🦀/�/\ufeff")], output: Buffer.from("é/🦀/�/\ufeff:1:hit\n").toString("base64") },
]) {
  test(`rg preserves byte-valued ${fixture.name}`, async () => {
    const memory = createMemoryFuseFileSystem();
    const names = new Map([["raw-dir", rawDirectory], ["raw-file", rawFile.subarray(3)]]);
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
    try {
      await mkdirFusePath(memory, "/raw-dir", { recursive: true });
      await writeFuseFile(memory, "/raw-dir/raw-file", Buffer.from("hit\n"));
      assert.deepEqual(Buffer.from(await readFuseFile(fs, new BytePath(Buffer.concat([Buffer.from("/"), rawFile])))), Buffer.from("hit\n"));
      await mkdirFusePath(fs, "/é/🦀/�", { recursive: true });
      await writeFuseFile(fs, "/é/🦀/�/\ufeff", Buffer.from("hit\n"));
      if (fixture.config) await writeFuseFile(fs, "/rgconfig", Buffer.from(fixture.config));
      const values = createCommandArguments(fixture.args.map(value => typeof value === "string" ? value : shellValueFromBytes(value)));
      const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
      const result = await createRgCommand({ maxOutputBytes: Buffer.from(fixture.output, "base64").length }).execute({
        command: "rg", args: values.args, argumentValues: values, cwd: "/",
        env: fixture.config ? { RIPGREP_CONFIG_PATH: "/rgconfig" } : {}, fs,
        stdin: toByteSource(""), signal: new AbortController().signal,
        stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
        stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
      });
      assert.equal(Buffer.concat(stderr).toString(), "");
      assert.equal(result.exitCode, 0);
      assert.deepEqual(Buffer.concat(stdout), Buffer.from(fixture.output, "base64"));
    } finally { await fs.destroy(); }
  });
}

test("byte-valued positional patterns keep their text semantics", () => {
  const values = createCommandArguments([shellValueFromBytes(Buffer.from([255])), shellValueFromBytes(rawFile)]);
  assert.deepEqual(parse(values).patterns, [values.args[0]]);
});
