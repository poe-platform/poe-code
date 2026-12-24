import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { toByteSource } from "safe-bash-contracts";
import { createPagerCommand } from "./index.js";

// util-linux 2.40.2 more.c display_file: 14 colons, the operand, 14 colons.
// more(1): +number and +/string select the starting position in each file.
// Keep this pager's noninteractive, byte-preserving formatting contract.
for (const [args, expected, errors = "", exitCode = 0] of [
  [["a", "b"], "::::::::::::::\na\n::::::::::::::\nskip\nmatch\ntail::::::::::::::\nb\n::::::::::::::\nfirst\nmatch\nlast\n"],
  [["+2", "a", "b"], "::::::::::::::\na\n::::::::::::::\nmatch\ntail::::::::::::::\nb\n::::::::::::::\nmatch\nlast\n"],
  [["+/match", "a", "b"], "::::::::::::::\na\n::::::::::::::\nmatch\ntail::::::::::::::\nb\n::::::::::::::\nmatch\nlast\n"],
  [["-N", "+2", "a", "b"], "::::::::::::::\na\n::::::::::::::\n     2  match\n     3  tail::::::::::::::\nb\n::::::::::::::\n     2  match\n     3  last\n"],
  [["+/last", "a", "b"], "::::::::::::::\na\n::::::::::::::\nskip\nmatch\ntail::::::::::::::\nb\n::::::::::::::\nlast\n", "more: Pattern not found\n", 1],
  [["empty", "b"], "::::::::::::::\nempty\n::::::::::::::\n::::::::::::::\nb\n::::::::::::::\nfirst\nmatch\nlast\n"],
  [["-N", "empty", "b"], "::::::::::::::\nempty\n::::::::::::::\n::::::::::::::\nb\n::::::::::::::\n     1  first\n     2  match\n     3  last\n"],
  [["a"], "::::::::::::::\na\n::::::::::::::\nskip\nmatch\ntail"],
  [["+/match", "b"], "::::::::::::::\nb\n::::::::::::::\nmatch\nlast\n"],
  [["empty"], "::::::::::::::\nempty\n::::::::::::::\n"],
] satisfies [string[], string, string?, number?][]) {
  test(`more preserves file boundaries: ${args.join(" ")}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const inputs = { a: "skip\nmatch\ntail", b: "first\nmatch\nlast\n", empty: "" };
    for (const [file, text] of Object.entries(inputs)) await writeFuseFile(fs, `/${file}`, new TextEncoder().encode(text));
    let stdout = "", stderr = "";
    const result = await createPagerCommand("more").execute({
      command: "more", args, cwd: "/", env: {}, fs,
      signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.deepEqual({ ...result, stdout, stderr }, { exitCode, stdout: expected, stderr: errors });
    for (const [file, text] of Object.entries(inputs)) assert.equal(new TextDecoder().decode(await readFuseFile(fs, `/${file}`)), text);
  });
}

for (const args of [["missing", "missing-again", "b"], ["-N", "missing", "b"]]) {
  test(`more skips unreadable files without banners: ${args.join(" ")}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/b", new TextEncoder().encode("next\n"));
    let stdout = "", stderr = "";
    const result = await createPagerCommand("more").execute({
      command: "more", args, cwd: "/", env: {}, fs,
      signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 1);
    assert.equal(stdout, `::::::::::::::\nb\n::::::::::::::\n${args[0] === "-N" ? "     1  " : ""}next\n`);
    assert.match(stderr, /more: missing: ENOENT/u);
    assert.equal(stderr.split("\n").length - 1, args[0] === "-N" ? 1 : 2);
  });
}

for (const maximum of [2, 3]) {
  test(`more banners preserve binary stdin and cumulative input quota ${maximum}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/b", Uint8Array.of(255, 0));
    const stdout: Uint8Array[] = [];
    let stderr = "";
    const result = await createPagerCommand("more", { maxInputBytes: maximum }).execute({
      command: "more", args: ["-", "b"], cwd: "/", env: {}, fs,
      signal: new AbortController().signal, stdin: toByteSource(Uint8Array.of(128)),
      stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.deepEqual({ ...result, stderr }, maximum === 3
      ? { exitCode: 0, stderr: "" } : { exitCode: 1, stderr: "more: input exceeds maximum size of 2 bytes\n" });
    assert.deepEqual(Buffer.concat(stdout), Buffer.concat([
      Buffer.from("::::::::::::::\n-\n::::::::::::::\n"), Buffer.from([128]),
      ...(maximum === 3 ? [Buffer.from("::::::::::::::\nb\n::::::::::::::\n"), Buffer.from([255, 0])] : []),
    ]));
    assert.deepEqual(await readFuseFile(fs, "/b"), Uint8Array.of(255, 0));
  });
}
