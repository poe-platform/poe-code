import assert from "node:assert/strict";
import test from "node:test";
import { BytePath, createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, writeFuseFile, type FuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { shellValueFromBytes } from "safe-bash-contracts/value";
import { createShufCommand } from "./index.js";

// GNU coreutils 9.7 treats file operands, -o and --random-source as pathname bytes.
for (const role of ["input", "output", "random"] as const) {
  for (const [label, name] of [
    ["relative byte path", Buffer.from("file\xff", "latin1")],
    ["absolute byte path", Buffer.from("/file\xfe", "latin1")],
    ["UTF-8 and BOM", Buffer.from("\ufeffcafé")],
  ] as const) {
    test(`shuf ${role} preserves ${label}`, async t => {
      const memory = createMemoryFuseFileSystem();
      t.after(() => memory.destroy());
      // Encode provider keys so the UTF-8-only memory backend preserves byte identity.
      const key = (bytes: Uint8Array) => Buffer.from(Buffer.from(bytes).toString("hex"));
      const fs: FuseFileSystem = { ...memory,
        lookup: (parent, bytes, options) => memory.lookup(parent, key(bytes), options),
        create: (parent, bytes, options) => memory.create!(parent, key(bytes), options),
        mkdir: (parent, bytes, options) => memory.mkdir!(parent, key(bytes), options),
      };
      const cwd = "/répertoire";
      await mkdirFusePath(fs, cwd);
      const path = new BytePath(name[0] === 47 ? name : Buffer.concat([Buffer.from(`${cwd}/`), name]));
      const paths = { input: `${cwd}/input` as string | BytePath, output: `${cwd}/output` as string | BytePath, random: `${cwd}/random` as string | BytePath };
      paths[role] = path;
      const input = Buffer.from("first\nsecond\n");
      const entropy = Uint8Array.of(0);
      await writeFuseFile(fs, paths.input, input);
      await writeFuseFile(fs, paths.random, entropy);
      await writeFuseFile(fs, paths.output, Buffer.from("old output\n"));
      const replacement = name.includes(255) || name.includes(254) ? new TextDecoder().decode(path.bytes()) : undefined;
      if (replacement) await writeFuseFile(fs, replacement, Buffer.from("wrong file\n"));
      const args = { input: "input", output: "output", random: "random" };
      const argumentValues = createCommandArguments([
        "-n1", role === "input" ? shellValueFromBytes(name) : args.input,
        "-o", role === "output" ? shellValueFromBytes(name) : args.output,
        "--random-source", role === "random" ? shellValueFromBytes(name) : args.random,
      ]);
      let stdout = "", stderr = "";
      const result = await createShufCommand().execute({
        command: "shuf", args: argumentValues.args, argumentValues, cwd, env: { LC_ALL: "C" }, fs,
        stdin: toByteSource(""), signal: new AbortController().signal,
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.deepEqual({ exitCode: result.exitCode, stdout, stderr }, { exitCode: 0, stdout: "", stderr: "" });
      assert.deepEqual(await readFuseFile(fs, paths.output), new Uint8Array(Buffer.from("first\n")));
      assert.deepEqual(await readFuseFile(fs, paths.input), new Uint8Array(input));
      assert.deepEqual(await readFuseFile(fs, paths.random), entropy);
      if (replacement) assert.equal(new TextDecoder().decode(await readFuseFile(fs, replacement)), "wrong file\n");
    });
  }
}
