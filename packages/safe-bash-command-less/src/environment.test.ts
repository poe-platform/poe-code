import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createLessCommand, createMoreCommand } from "./index.js";

for (const args of [[], ["-n"]]) {
  test(`published less honors defaults and charset with CLI args ${JSON.stringify(args)}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const stdout: Uint8Array[] = [];
    let stderr = "";
    const result = await createLessCommand().execute({
      command: "less", args, cwd: "/", fs,
      env: { LESS: "-NpCafé noir", LESSCHARSET: "latin1", LANG: "en_US.UTF-8" },
      signal: new AbortController().signal,
      stdin: toByteSource(Buffer.from("skip\nCafé noir\ntail\n", "latin1")),
      stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0);
    assert.equal(stderr, "");
    assert.deepEqual(Buffer.concat(stdout), Buffer.from(args.length ? "Café noir\ntail\n" : "     2  Café noir\n     3  tail\n", "latin1"));
  });
}

for (const createCommand of [createLessCommand, createMoreCommand]) for (const locale of ["C.UTF-8", "C"]) {
  const name = createCommand().name;
  test(`${name} entry point uses ${locale} search classes and preserves bytes`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = Buffer.concat([Buffer.from("skip\né\n"), Buffer.from([0xff, 0, 10])]);
    const stdout: Uint8Array[] = [];
    let stderr = "";
    const result = await createCommand().execute({
      command: name, args: name === "less" ? ["-p", "^[[:alpha:]]$"] : ["+/^[[:alpha:]]$"], cwd: "/", env: { LC_ALL: locale }, fs,
      signal: new AbortController().signal, stdin: toByteSource(input),
      stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    const found = locale === "C.UTF-8";
    assert.equal(result.exitCode, found ? 0 : 1);
    assert.equal(stderr, found ? "" : `${name}: Pattern not found\n`);
    assert.deepEqual(Buffer.concat(stdout), found ? input.subarray(5) : input);
  });
}
