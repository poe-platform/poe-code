import assert from "node:assert/strict";
import { test } from "node:test";
import { BytePath, createMemoryFuseFileSystem, type FuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { shellValueFromBytes } from "safe-bash-contracts/value";
import { createTsortCommand } from "./index.js";

function byteFileSystem(): FuseFileSystem {
  const memory = createMemoryFuseFileSystem();
  // The pinned memory provider requires UTF-8; hex keys model a byte-capable provider.
  const key = (name: Uint8Array) => Buffer.from(Buffer.from(name).toString("hex"));
  return {
    ...memory,
    lookup: (parent, name, options) => memory.lookup(parent, key(name), options),
    create: (parent, name, options) => memory.create!(parent, key(name), options),
    mkdir: (parent, name, mode, options) => memory.mkdir!(parent, key(name), mode, options),
  };
}

for (const locale of ["C", "C.UTF-8"]) {
  for (const absolute of [false, true]) {
    for (const name of [Buffer.from([255]), Buffer.from("é"), Buffer.from("\ufeffpairs")]) {
      test(`tsort reads byte filenames: ${name.toString("hex")}, absolute=${absolute}, ${locale}`, async t => {
        const fs = byteFileSystem();
        t.after(() => fs.destroy());
        await mkdirFusePath(fs, "/été");
        const path = new BytePath(Buffer.concat([Buffer.from("/été/"), name]));
        const input = Buffer.from("a b b c");
        await writeFuseFile(fs, path, input);
        const values = createCommandArguments([shellValueFromBytes(absolute ? path.bytes() : name)]);
        let stdout = "", stderr = "";
        const result = await createTsortCommand().execute({
          command: "tsort", args: values.args, argumentValues: values, cwd: "/été", env: { LC_ALL: locale },
          fs, stdin: toByteSource("unused stdin"),
          stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
          signal: new AbortController().signal,
        });
        assert.deepEqual({ exitCode: result.exitCode, stdout, stderr }, { exitCode: 0, stdout: "a\nb\nc\n", stderr: "" });
        assert.deepEqual(await readFuseFile(fs, path), new Uint8Array(input));
      });
    }
  }

  // GNU coreutils filename quoting preserves valid UTF-8 and escapes invalid bytes.
  for (const [name, quoted] of [
    [Buffer.from([255]), "''$'\\377'"],
    [Buffer.from([0x63, 0x61, 0x66, 0xc3, 0xa9, 255]), locale === "C" ? "'caf'$'\\303\\251\\377'" : "'café'$'\\377'"],
    [Buffer.from([0xc3, 0x28]), "''$'\\303''('"],
  ] as const) {
    for (const [kind, input, message, output] of [
      ["missing", "", "No such file or directory", ""],
      ["directory", "", "read error: Is a directory", ""],
      ["odd", "a b c", "input contains an odd number of tokens", ""],
      ["cycle", "a b b a", "input contains a loop:\ntsort: a\ntsort: b", "a\nb\n"],
    ] as const) {
      test(`tsort diagnoses byte filenames: ${name.toString("hex")}, ${kind}, ${locale}`, async t => {
        const fs = byteFileSystem();
        t.after(() => fs.destroy());
        const path = new BytePath(Buffer.concat([Buffer.from("/"), name]));
        if (kind === "directory") await mkdirFusePath(fs, path);
        if (kind === "odd" || kind === "cycle") await writeFuseFile(fs, path, Buffer.from(input));
        const values = createCommandArguments([shellValueFromBytes(name)]);
        let stdout = "", stderr = "";
        const result = await createTsortCommand().execute({
          command: "tsort", args: values.args, argumentValues: values, cwd: "/", env: { LC_ALL: locale },
          fs, stdin: toByteSource(""),
          stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
          signal: new AbortController().signal,
        });
        assert.deepEqual({ exitCode: result.exitCode, stdout, stderr }, {
          exitCode: 1, stdout: output, stderr: `tsort: ${quoted}: ${message}\n`,
        });
      });
    }
  }
}

for (const [name, limits, message] of [
  [Uint8Array.of(255), { maxInputBytes: 2 }, "input bytes limit exceeded"],
  [Uint8Array.of(255, 0), {}, "NUL is not supported in arguments"],
] as const) {
  test(`tsort keeps byte filename boundaries: ${message}`, async t => {
    const fs = byteFileSystem();
    t.after(() => fs.destroy());
    const path = new BytePath(Uint8Array.of(47, 255));
    const input = Buffer.from("a b");
    await writeFuseFile(fs, path, input);
    const values = createCommandArguments([shellValueFromBytes(name)]);
    let stdout = "", stderr = "";
    const result = await createTsortCommand({ limits }).execute({
      command: "tsort", args: values.args, argumentValues: values, cwd: "/", env: {},
      fs, stdin: toByteSource(""),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      signal: new AbortController().signal,
    });
    assert.deepEqual({ exitCode: result.exitCode, stdout, stderr }, {
      exitCode: 1, stdout: "", stderr: `tsort: ${message}\n`,
    });
    assert.deepEqual(await readFuseFile(fs, path), new Uint8Array(input));
  });
}
