import { linkFusePath, mkdirFusePath, readFuseDirectory, readFuseFile, renameFusePath, statFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, createMountFuseFileSystem, createReadOnlyFuseFileSystem, type FuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource, type CommandDefinition } from "safe-bash-contracts";
import { createSedCommand, createSedCommands, sedCommands } from "./index.js";

async function run(command: CommandDefinition, args: string[], input = "", fs: FuseFileSystem | FuseFileSystem = createMemoryFuseFileSystem(), env: Record<string, string> = {}) {
  const values = createCommandArguments(args);
  let stdout = "", stderr = "";
  const result = await command.execute({
    command: command.name, args: values.args, argumentValues: values, cwd: "/", env,
    fs: "lookup" in fs ? fs : fs, stdin: toByteSource(input),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    signal: new AbortController().signal,
  });
  return { ...result, stdout, stderr };
}

for (const separator of ["\n", "\0"]) {
  test(`sed F retains operand names during in-place editing with ${JSON.stringify(separator)}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const files = ["./first", "/second"];
    const input = `one${separator}two${separator}`;
    for (const file of files) await writeFuseFile(fs, file, Buffer.from(input));
    const result = await run(createSedCommand(), [...(separator === "\0" ? ["-z"] : []), "-i.bak", "F", ...files], "", fs);
    assert.deepEqual(result, { exitCode: 0, stdout: "", stderr: "" });
    for (const file of files) {
      assert.equal(Buffer.from(await readFuseFile(fs, file)).toString(), `${file}${separator}one${separator}${file}${separator}two${separator}`);
      assert.equal(Buffer.from(await readFuseFile(fs, file + ".bak")).toString(), input);
    }
  });
}

test("sed F reports ordinary file and stdin operands without modifying the file", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/file", Buffer.from("one\n"));
  assert.deepEqual(await run(createSedCommand(), ["-n", "F", "./file", "-"], "two\n", fs),
    { exitCode: 0, stdout: "./file\n-\n", stderr: "" });
  assert.equal(Buffer.from(await readFuseFile(fs, "/file")).toString(), "one\n");
});

for (const [suffix, backup] of [["bak_*", "bak_f1"], ["*.orig", "f1.orig"], ["*-copy-*", "f1-copy-f1"], [".bak", "f1.bak"]]) {
  test(`sed expands in-place backup suffix ${suffix}`, async () => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/bk");
    await writeFuseFile(fs, "/f1", Buffer.from("a\n"));
    const result = await run(createSedCommand(), [`-i${suffix}`, "s/a/b/", "f1"], "", fs);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "");
    assert.equal(Buffer.from(await readFuseFile(fs, "/" + backup)).toString(), "a\n");
    assert.equal(Buffer.from(await readFuseFile(fs, "/f1")).toString(), "b\n");
  });
}

test("sed backups beside nested inputs preserve permissions and replace an existing backup", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/dir");
  await writeFuseFile(fs, "/dir/f1", Buffer.from("a\n"), { mode: 0o640 });
  await writeFuseFile(fs, "/dir/f1.orig", Buffer.from("previous\n"), { mode: 0o600 });
  const result = await run(createSedCommand(), ["-i.orig", "s/a/b/", "dir/f1"], "", fs);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(Buffer.from(await readFuseFile(fs, "/dir/f1.orig")).toString(), "a\n");
  assert.equal((await statFusePath(fs, "/dir/f1.orig")).mode! & 0o777, 0o640);
  assert.equal(Buffer.from(await readFuseFile(fs, "/dir/f1")).toString(), "b\n");
});

for (const suffix of ["missing/*.orig", "*", "bk/*.orig"]) {
  test(`sed refuses unsafe backup ${suffix} without editing the input`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/f1", Buffer.from("a\n"));
    await mkdirFusePath(fs, "/real");
    await symlinkFusePath(fs, "real", "/bk");
    const result = await run(createSedCommand(), [`-i${suffix}`, "s/a/b/", "f1"], "", fs);
    assert.notEqual(result.exitCode, 0);
    assert.equal(Buffer.from(await readFuseFile(fs, "/f1")).toString(), "a\n");
    assert.deepEqual(await readFuseDirectory(fs, "/real"), []);
  });
}

for (const [program, input, expected] of [
  ["y/é/e/", "aéb\n", "aeb\n"],
  ["y/ÀÉ/ae/", "ÀÉ x\n", "ae x\n"],
  ["y/abc/αβγ/", "abc\n", "αβγ\n"],
  ["y/😀é/e🦊/", "😀é界\n", "e🦊界\n"],
] as const) {
  test(`sed transliterates UTF-8 characters: ${program}`, async () => {
    const result = await run(createSedCommand(), [program], input);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, expected);
    assert.equal(result.stderr, "");
  });
}

test("sed translation cache respects locale and character counts", async () => {
  for (const locale of ["C.UTF-8", "C", "POSIX", "C.UTF-8"]) {
    const result = await run(createSedCommand(), ["y/é/e/"], "é\n", undefined, { LC_ALL: locale });
    assert.equal(result.exitCode, locale === "C.UTF-8" ? 0 : 2);
  }
  const result = await run(createSedCommand(), ["y/é/ab/"], "é\n");
  assert.equal(result.exitCode, 2);
  assert.match(result.stderr, /translation sets have different lengths/);
});

test("sed bounds expanding UTF-8 translations", async () => {
  const result = await run(createSedCommand({ maxBufferBytes: 16 }), ["y/a/😀/"], "aaaaa\n");
  assert.equal(result.exitCode, 2);
  assert.match(result.stderr, /buffer limit exceeded/);
});

test("sed transliteration preserves malformed bytes and reads UTF-8 program files", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", new Uint8Array([0xff, 0xc3, 0xa9, 0xc3, 0x0a]));
  await writeFuseFile(fs, "/program", new TextEncoder().encode("y/é/e/;w /output"));
  const result = await run(createSedCommand(), ["-n", "-f", "/program", "/input"], "", fs);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(await readFuseFile(fs, "/output"), new Uint8Array([0xff, 0x65, 0xc3, 0x0a]));
});

for (const [args, input, stdout, stderr] of [
  [["-n", "s/a/X/w /dev/stdout"], "ab\ncd\n", "Xb\n", ""],
  [["w /dev/stderr"], "ab\n", "ab\n", "ab\n"],
  [["w /dev/stdout"], "ab", "abab", ""],
  [["-n", "s/a/X/w /dev/stderr"], "ab\ncd\n", "", "Xb\n"],
  [["-n", "-z", "w /dev/stdout"], "ab\0cd", "ab\0cd", ""],
  [["-n", "w /dev/stderr\nw /dev/stderr"], "ab", "", "ab\nab"],
  [["-n", "s/a/X/w /dev/stdout"], "cd\n", "", ""],
] as const) {
  test(`sed writes to process streams: ${JSON.stringify({ args, input })}`, async () => {
    const fs = createReadOnlyFuseFileSystem(createMemoryFuseFileSystem());
    const result = await run(createSedCommand(), [...args], input, fs);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, stdout);
    assert.equal(result.stderr, stderr);
  });
}

test("sed in-place stream writes use the process stdout", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", Buffer.from("ab\ncd\n"));
  const result = await run(createSedCommand(), ["-i", "s/a/X/w /dev/stdout", "/input"], "", fs);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "Xb\n");
  assert.equal(result.stderr, "");
  assert.equal(Buffer.from(await readFuseFile(fs, "/input")).toString(), "Xb\ncd\n");
});

for (const [program, input, expected] of [
  ["$a\\", "a\n", "a\n"],
  ["$a\\", "a", "a\n"],
  ["c\\", "a\n", ""],
  ["1i\\", "a\n", "a\n"],
  ["a\\\n", "a\n", "a\n\n"],
  ["i\\\n", "a\n", "\na\n"],
  ["c\\\n", "a\n", "\n"],
] as const) {
  test(`sed distinguishes missing text from a blank text line: ${JSON.stringify({ program, input })}`, async () => {
    const result = await run(createSedCommand(), [program], input);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, expected);
    assert.equal(result.stderr, "");
  });
}

test("sed replaces a symlink before a subsequent follow-symlinks edit", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/f", Buffer.from("a\n"), { mode: 0o640 });
  await symlinkFusePath(fs, "f", "/l");
  const first = await run(createSedCommand(), ["-i", "s/a/b/", "/l"], "", fs);
  assert.equal(first.exitCode, 0, first.stderr);
  assert.equal(first.stderr, "");
  assert.equal(Buffer.from(await readFuseFile(fs, "/l")).toString(), "b\n");
  assert.equal((await statFusePath(fs, "/l", { followFinal: false })).type, "file");
  assert.equal((await statFusePath(fs, "/l")).mode! & 0o777, 0o640);
  const second = await run(createSedCommand(), ["-i", "--follow-symlinks", "s/a/c/", "/l"], "", fs);
  assert.equal(second.exitCode, 0, second.stderr);
  assert.equal(second.stderr, "");
  assert.equal(Buffer.from(await readFuseFile(fs, "/f")).toString(), "a\n");
});

for (const follow of [false, true]) test(`sed continues after a dangling symlink: follow=${follow}`, async () => {
  const fs = createMemoryFuseFileSystem();
  await symlinkFusePath(fs, "absent", "/dangling");
  await writeFuseFile(fs, "/f", Buffer.from("a\n"));
  const result = await run(createSedCommand(), ["-i", ...(follow ? ["--follow-symlinks"] : []), "s/a/b/", "/dangling", "/f"], "", fs);
  assert.equal(result.exitCode, 2);
  assert.equal(Buffer.from(await readFuseFile(fs, "/f")).toString(), "b\n");
  assert.equal((await statFusePath(fs, "/dangling", { followFinal: false })).type, "symlink");
});

for (const follow of [false, true]) for (const suffix of ["", ".bak"]) {
  test(`sed edits chained symlinks: follow=${follow}, backup=${suffix}`, async () => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/dir");
    await writeFuseFile(fs, "/dir/f", Buffer.from("a\n"));
    await symlinkFusePath(fs, "dir/f", "/middle");
    await symlinkFusePath(fs, "middle", "/l");
    const result = await run(createSedCommand(), ["-i" + suffix, ...(follow ? ["--follow-symlinks"] : []), "s/a/c/", "/l"], "", fs);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(Buffer.from(await readFuseFile(fs, "/l")).toString(), "c\n");
    assert.equal((await statFusePath(fs, "/l", { followFinal: false })).type, follow ? "symlink" : "file");
    assert.equal(Buffer.from(await readFuseFile(fs, "/dir/f")).toString(), follow ? "c\n" : "a\n");
    if (suffix) {
      const backup = (follow ? "/dir/f" : "/l") + suffix;
      assert.equal((await statFusePath(fs, backup, { followFinal: false })).type, follow ? "file" : "symlink");
      assert.equal(Buffer.from(await readFuseFile(fs, backup)).toString(), "a\n");
    }
  });
}

for (const input of ["a", "a\n"]) {
  test(`sed empty append makes in-place final newline idempotent: ${JSON.stringify(input)}`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input", Buffer.from(input));
    for (let iteration = 0; iteration < 2; iteration++) {
      const result = await run(createSedCommand(), ["-i", "-e", "$a\\", "/input"], "", fs);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, "");
      assert.equal(Buffer.from(await readFuseFile(fs, "/input")).toString(), "a\n");
    }
  });
}

for (const suffix of ["", ".bak", ".new"]) {
  for (const hardlinked of [false, true]) {
    test(`standalone sed edits a nested mount with suffix '${suffix}' and hardlinked ${hardlinked}`, async () => {
      const backing = createMemoryFuseFileSystem();
      await writeFuseFile(backing, "/file", Buffer.from("old\n"), { mode: 0o640 });
      if (hardlinked) await linkFusePath(backing, "/file", "/peer");
      if (suffix === ".bak") await writeFuseFile(backing, "/file.bak", Buffer.from("previous\n"), { mode: 0o600 });
      const root = createMemoryFuseFileSystem();
      await mkdirFusePath(root, "/private/tmp", { recursive: true });
      const fs = createMountFuseFileSystem([{ path: "/", core: root, readOnly: false }, { path: "/private/tmp/project", core: backing, readOnly: false }]);
      const result = await run(createSedCommand(), [`-i${suffix}`, "s/old/new/", "/private/tmp/project/file"], "", fs);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(Buffer.from(await readFuseFile(backing, "/file")).toString(), "new\n");
      assert.equal((await statFusePath(backing, "/file")).mode! & 0o7777, 0o640);
      if (suffix) {
        assert.equal(Buffer.from(await readFuseFile(backing, "/file" + suffix)).toString(), "old\n");
        assert.equal((await statFusePath(backing, "/file" + suffix)).mode! & 0o7777, 0o640);
      }
      if (hardlinked) assert.equal(Buffer.from(await readFuseFile(backing, "/peer")).toString(), "old\n");
      assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["file", ...(suffix ? ["file" + suffix] : []), ...(hardlinked ? ["peer"] : [])]);
    });
  }
}

for (const refusal of ["synthetic ancestry", "read-only", "replaced ancestor", "cancellation"] as const) {
  for (const suffix of ["", ".bak"]) test(`standalone mounted sed preserves data on ${refusal}, suffix '${suffix}'`, async () => {
    const backing = createMemoryFuseFileSystem(), root = createMemoryFuseFileSystem();
    await writeFuseFile(backing, "/file", Buffer.from("old\n"));
    await writeFuseFile(backing, "/file.bak", Buffer.from("previous\n"));
    if (refusal !== "synthetic ancestry") await mkdirFusePath(root, "/private/tmp", { recursive: true });
    const mounted = createMountFuseFileSystem([{ path: "/", core: root, readOnly: false }, { path: "/private/tmp/project", core: backing, readOnly: refusal === "read-only" }]);
    const controller = new AbortController();
    let staged = false;
    const fs = { ...mounted, async publish(...args: Parameters<NonNullable<FuseFileSystem["publish"]>>) {
      staged = true;
      if (refusal === "replaced ancestor") {
        await renameFusePath(root, "/private", "/held");
        await mkdirFusePath(root, "/private/tmp", { recursive: true });
      }
      if (refusal === "cancellation") controller.abort(new Error("cancel edit"));
      return mounted.publish!(...args);
    } };
    const values = createCommandArguments([`-i${suffix}`, "s/old/new/", "/private/tmp/project/file"]);
    const invocation = createSedCommand().execute({
      command: "sed", args: values.args, argumentValues: values, cwd: "/", env: {}, fs,
      stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} }, signal: controller.signal,
    });
    if (refusal === "cancellation") await assert.rejects(async () => invocation, error => error === controller.signal.reason);
    else assert.notEqual((await invocation).exitCode, 0);
    assert.equal(staged, true);
    assert.equal(Buffer.from(await readFuseFile(backing, "/file")).toString(), "old\n");
    assert.equal(Buffer.from(await readFuseFile(backing, "/file.bak")).toString(), "previous\n");
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["file", "file.bak"]);
  });
}

test("standalone sed works with only portable filesystem and command contracts", async () => {
  assert.equal(createSedCommand().name, "sed");
  assert.ok(createSedCommands().some(command => command.name === "sed"));
  assert.equal(sedCommands().name, "sed-commands");
  const result = await run(createSedCommand(), ["s/old/new/g"], "old old\n");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "new new\n");
});


test("sed bounds retained program caches across distinct scripts", async (t) => {
  const caches = new Set<Map<unknown, unknown>>();
  const originalSet = Map.prototype.set;
  t.mock.method(Map.prototype, "set", function (this: Map<unknown, unknown>, key: unknown, value: unknown) {
    if (typeof value === "object" && value !== null && "program" in value && "steps" in value) caches.add(this);
    return originalSet.call(this, key, value);
  });
  const command = createSedCommand();
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", new TextEncoder().encode("x\n"));
  for (let i = 0; i < 80; i++) {
    const pair = await run(command, [`s/cache${i}/x/;s/x/y/`, "/input"], "", fs);
    assert.equal(pair.exitCode, 0, pair.stderr);
    assert.equal(pair.stdout, "y\n");
    const result = await run(command, [`s/general${i}/z/`], `general${i}\n`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "z\n");
  }
  assert.ok(caches.size > 0, "program caching was exercised");
  for (const cache of caches) assert.ok(cache.size <= 64, `retained ${cache.size} programs`);
  const replay = await run(command, ["s/general0/z/"], "general0\n");
  assert.equal(replay.stdout, "z\n");
  assert.equal(replay.exitCode, 0, replay.stderr);
});


test("sed shares byte-oriented programs between file and stdin execution", async () => {
  const command = createSedCommand();
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", new TextEncoder().encode("café\n"));
  for (const args of [["s/café/tea/;s/tea/done/", "/input"], ["s/café/tea/;s/tea/done/"]]) {
    const result = await run(command, args, "café\n", fs);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "done\n");
  }
});

for (const [args, input, expected] of [
  [["s/a.b/MATCH/"], "a😀b\n", "MATCH\n"],
  [["s/a[^x]b/MATCH/"], "a😀b\n", "MATCH\n"],
  [["-E", "s/a.{2,}b/MATCH/"], "a😀b\n", "a😀b\n"],
  [["-E", "s/(😀+)/[\\1]/g"], "😀x😀😀\n", "[😀]x[😀😀]\n"],
] as const) test(`sed matches UTF-8 characters: ${args.join(" ")}`, async () => {
  const command = createSedCommand();
  for (const env of [{}, { LC_ALL: "C.UTF-8" }]) {
    const result = await run(command, [...args], input, createMemoryFuseFileSystem(), env);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, expected);
  }
});

test("sed cached patterns retain explicit C locale byte matching", async () => {
  const command = createSedCommand();
  for (const [env, expected] of [[{}, "MATCH\n"], [{LC_ALL:"C"}, "a😀b\n"], [{LC_CTYPE:"POSIX"}, "a😀b\n"], [{LANG:"en_US.UTF-8"}, "MATCH\n"]] as const) {
    const result = await run(command, ["s/a.b/MATCH/"], "a😀b\n", createMemoryFuseFileSystem(), env);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, expected);
  }
});

for (const prefix of ["", "^"]) {
  for (const [address, expected] of [
    ["1", "BAR QUX\nfoo QUX\nfoo QUX\n"],
    ["1,2", "BAR QUX\nBAR QUX\nfoo QUX\n"],
    ["2!", "BAR QUX\nfoo QUX\nBAR QUX\n"],
  ]) test(`paired sed respects ${address} with prefix ${prefix}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const input = "foo baz\n".repeat(3);
    await writeFuseFile(fs, "/input", new TextEncoder().encode(input));
    for (const files of [[], ["/input"]]) {
      const result = await run(createSedCommand(), [`${address}s/${prefix}foo/BAR/;s/baz/QUX/`, ...files], input, fs);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, expected);
    }
  });
}

for (const [program, expected] of [
  ["s/^foo/qux/;s/baz/&-&/", "qux baz-baz\n"],
  ["s/^foo/qux/;s/b\\(a\\)\\(z\\)/\\2/", "qux z\n"],
  ["s/^f\\(o\\+\\)/\\1-\\1/;s/baz/qux/", "oo-oo qux\n"],
]) test(`paired sed expands ${program}`, async () => {
  const fs = createMemoryFuseFileSystem();
  const input = "foo baz\n".repeat(40);
  await writeFuseFile(fs, "/input", new TextEncoder().encode(input));
  for (const files of [[], ["/input"]]) {
    const result = await run(createSedCommand(), [program!, ...files], input, fs);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, expected!.repeat(40));
  }
});

for (const sink of ["writeSync", "writeRangeSync", "writeImmutableSync"] as const) {
  test(`sed output survives later invocations with ${sink}`, async () => {
    const command = createSedCommand();
    const fs = createMemoryFuseFileSystem();
    const input = "hello world\n".repeat(100);
    await writeFuseFile(fs, "/input", new TextEncoder().encode(input));
    async function capture(program: string) {
      const chunks: Uint8Array[] = [];
      const values = createCommandArguments([program, "/input"]);
      const retain = (bytes: Uint8Array) => { chunks.push(bytes); return true; };
      const context = {
        command: "sed", args: values.args, argumentValues: values, cwd: "/", env: {}, fs: fs,
        stdin: toByteSource(""), signal: new AbortController().signal,
        stdout: {
          async write(bytes: Uint8Array) { retain(bytes); },
          writeSync: retain,
          ...(sink === "writeRangeSync" ? { writeRangeSync: (bytes: Uint8Array, length: number) => retain(bytes.subarray(0, length)) } : {}),
          ...(sink === "writeImmutableSync" ? { writeImmutableSync: retain } : {}),
        },
        stderr: { async write() {} },
        _fastMemoryBackingFs: fs,
      };
      assert.equal((await command.execute(context)).exitCode, 0);
      return chunks;
    }
    const pair = "s/^hello/HELLO/;s/world/WORLD/";
    const first = await capture(pair);
    await writeFuseFile(fs, "/output", first[0]!);
    await capture("s/hello/other/");
    const replay = await capture(pair);
    await capture("s/^hello/xxxxx/;s/world/yyyyy/");
    const decode = (chunks: Uint8Array[]) => chunks.map(bytes => new TextDecoder().decode(bytes)).join("");
    assert.equal(decode(first), "HELLO WORLD\n".repeat(100));
    assert.equal(decode(replay), "HELLO WORLD\n".repeat(100));
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/output")), "HELLO WORLD\n".repeat(100));
  });
}

test("sed transforms batched memory input without a global Buffer", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", new TextEncoder().encode("foo baz\n".repeat(40)));
  const originalBuffer = globalThis.Buffer;
  Object.defineProperty(globalThis, "Buffer", { value: undefined, configurable: true, writable: true });
  try {
    for (let invocation = 0; invocation < 2; invocation++) {
      const result = await run(createSedCommand(), ["s/^foo/qux/;s/baz/zip/", "/input"], "", fs);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, "qux zip\n".repeat(40));
    }
  } finally {
    Object.defineProperty(globalThis, "Buffer", { value: originalBuffer, configurable: true, writable: true });
  }
});

test("sed preserves retained synchronous chunks across multiple flushes", async () => {
  const chunks: Uint8Array[] = [];
  const stdout = { async write(bytes: Uint8Array) { chunks.push(bytes); }, writeSync(bytes: Uint8Array) { chunks.push(bytes); return true; } };
  const input = "first row\n".repeat(7000) + "last row\n".repeat(7000);
  const values = createCommandArguments(["s/row/ROW/"]);
  const result = await createSedCommand().execute({
    command: "sed", args: values.args, argumentValues: values, cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), stdin: toByteSource(input),
    signal: new AbortController().signal,
    stdout,
    stderr: { async write() { assert.fail("unexpected diagnostic"); } },
  });
  assert.equal(result.exitCode, 0);
  assert.ok(chunks.length > 1);
  assert.equal(Buffer.concat(chunks).toString(), "first ROW\n".repeat(7000) + "last ROW\n".repeat(7000));
});

for (const [script, input, expected] of [
  ["s/(hello) (world)/\\U\\1 \\E\\2/", "hello world\n", "HELLO world\n"],
  ["s/(HELLO) (WORLD)/\\L\\1 \\E\\2/", "HELLO WORLD\n", "hello WORLD\n"],
  ["s/(hello) (world)/\\u\\1 \\u\\2/", "hello world\n", "Hello World\n"],
  ["s/(HELLO) (WORLD)/\\l\\1 \\l\\2/", "HELLO WORLD\n", "hELLO wORLD\n"],
  ["s/.*/\\U&/", "café\n", "CAFÉ\n"],
  ["s/a/\\uécole/", "a\n", "École\n"],
  ["s/a/\\u🦊abc/", "a\n", "🦊abc\n"],
  ["s/^foo/\\U&/;s/bar/\\u&/", "foo bar\nfoo bar\n", "FOO Bar\nFOO Bar\n"],
] as const) test(`sed converts replacement case: ${script}`, async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", new TextEncoder().encode(input));
  for (const args of [["-E", script], ["-E", script, "/input"]]) {
    const result = await run(createSedCommand(), args, input, fs);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, expected);
  }
});

test("sed reuses cached non-ASCII programs across file and stdin execution", async (t) => {
  const originalGet = Map.prototype.get;
  let hits = 0;
  t.mock.method(Map.prototype, "get", function (this: Map<unknown, unknown>, key: unknown) {
    const value = originalGet.call(this, key);
    if (typeof value === "object" && value !== null && "program" in value && "steps" in value) hits++;
    return value;
  });
  const command = createSedCommand();
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", new TextEncoder().encode("crème brûlée\n"));
  const script = "s/crème brûlée/dessert/;s/dessert/done/";
  const first = await run(command, [script, "/input"], "", fs);
  assert.equal(first.exitCode, 0, first.stderr);
  assert.equal(first.stdout, "done\n");
  const previousHits = hits;
  const second = await run(command, [script], "crème brûlée\n", fs);
  assert.equal(second.exitCode, 0, second.stderr);
  assert.equal(second.stdout, "done\n");
  assert.equal(hits, previousHits + 1);
});

test("concurrent sed file writes preserve small batches with different record widths", async () => {
  const command = createSedCommand();
  await Promise.all([4, 8].map(async width => {
    const fs = createMemoryFuseFileSystem();
    const input = Array.from({ length: 20 }, (_, i) => `${String(i).padStart(width, "0")}\n`).join("");
    assert.ok(input.length < 256, "exercise the uncached record batch path");
    await writeFuseFile(fs, "/input", new TextEncoder().encode(input));
    const result = await run(command, ["w /output", "/input"], "", fs);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, input);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/output")), input);
  }));
});

for (const [args, input, expected] of [
  [["N;s/\\n/-/"], "a\nb\nc\n", "a-b\nc\n"],
  [["aX\nN"], "a\nb\nc\n", "X\na\nb\nc\nX\n"],
  [["-n", "aX\nN"], "a\nb\nc\n", "X\nX\n"],
  [["N;s/\\n/-/"], "a\nb\nc", "a-b\nc"],
  [["N;s/\\n/-/"], "a\nb\n", "a-b\n"],
  [["N;s/\\n/-/"], "", ""],
  [["N;s/c/changed/"], "c\n", "c\n"],
  [["{N;};s/c/changed/"], "c\n", "c\n"],
  [["-n", "N;s/\\n/-/p"], "a\nb\nc\n", "a-b\n"],
  [["-n", "{N;};p"], "c\n", ""],
  [["N;N;s/a/changed/"], "a\nb", "a\nb"],
  [["n;s/./changed/"], "c\n", "c\n"],
  [["-z", "N"], "a\0b\0c\0", "a\0b\0c\0"],
  [["-z", "N"], "a\0b\0c", "a\0b\0c"],
] as const) {
  test(`sed next-record EOF ${JSON.stringify({ args, input })}`, async () => {
    const result = await run(createSedCommand(), [...args], input);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, expected);
    assert.equal(result.stderr, "");
  });
}

test("sed next-record EOF preserves the last in-place record", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", Buffer.from("a\nb\nc\n"));
  const result = await run(createSedCommand(), ["-i", "N;s/\\n/-/", "/input"], "", fs);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
  assert.equal(Buffer.from(await readFuseFile(fs, "/input")).toString(), "a-b\nc\n");
});


// GNU sed mode rules from sed/compile.c and sed/regexp.c; no native reference calls.
for (const mode of ["default", "--posix", "POSIXLY_CORRECT"]) {
  test(`sed ${mode} handles N at EOF and retains supported syntax`, async () => {
    const flags = mode === "--posix" ? [mode] : [];
    const env = mode === "POSIXLY_CORRECT" ? { POSIXLY_CORRECT: "" } : {};
    for (const [script, input, expected] of [
      ["N;s/\\n/-/", "a\nb\nc\n", mode === "default" ? "a-b\nc\n" : "a-b\n"],
      ["N;s/\\n/-/", "a\nb\n", "a-b\n"],
      ["n", "a\n", "a\n"],
      ["s/a/b/", "a\n", "b\n"],
    ]) {
      const result = await run(createSedCommand(), [...flags, script!], input, undefined, env);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, expected);
    }
  });
}

for (const script of ["Q", "z", "F", "T", "0,/a/p", "1~2p", "1,+1p", "1,~2p", "s/a/b/i", "/a/Ip", "q 1", "l 10", "a text", "1,2i\\\ntext", "1,2=", "1,2l"]) {
  test(`sed --posix rejects GNU syntax before file side effects: ${script}`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input", Buffer.from("a\nb\n"));
    for (const flags of [[], ["--posix"], []]) {
      const result = await run(createSedCommand(), [...flags, "-i", `w /output\n${script}`, "/input"], "", fs);
      assert.equal(result.exitCode, flags.length ? 2 : script === "q 1" ? 1 : 0, result.stderr);
      if (flags.length) {
        assert.equal(result.stdout, "");
        assert.notEqual(result.stderr, "");
      }
    }
  });
}

test("sed POSIXLY_CORRECT preserves GNU syntax and --posix takes precedence", async () => {
  assert.equal((await run(createSedCommand(), ["Q"], "a\n", undefined, { POSIXLY_CORRECT: "1" })).exitCode, 0);
  assert.equal((await run(createSedCommand(), ["--posix", "Q"], "a\n", undefined, { POSIXLY_CORRECT: "1" })).exitCode, 2);
});

test("sed --posix rejects programs without truncating output or editing input", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", Buffer.from("a\n"));
  await writeFuseFile(fs, "/output", Buffer.from("keep\n"));
  const result = await run(createSedCommand(), ["--posix", "-i", "w /output\nz", "/input"], "", fs);
  assert.equal(result.exitCode, 2);
  assert.equal(Buffer.from(await readFuseFile(fs, "/input")).toString(), "a\n");
  assert.equal(Buffer.from(await readFuseFile(fs, "/output")).toString(), "keep\n");
});


for (const [script, input, normal, strict] of [
  ["s/a\\+/X/", "aaa a+\n", "X a+\n", "aaa X\n"],
  ["s/a\\|b/X/", "a|b\n", "X|b\n", "X\n"],
  ["s/a/\\U&/", "a\n", "A\n", "Ua\n"],
] as const) {
  test(`sed --posix disables GNU regex and replacement syntax: ${script}`, async () => {
    for (const flags of [[], ["--posix"], []]) {
      const result = await run(createSedCommand(), [...flags, script], input);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, flags.length ? strict : normal);
    }
  });
}

// Recorded GNU sed locale behavior; repeat locales to exercise cached programs.
test("sed retains collation locale in substitutions and addresses", async () => {
  for (const [env, expected] of [
    [{ LC_ALL: "en_US.UTF-8" }, "X\n"],
    [{ LC_ALL: "sv_SE.UTF-8" }, "ä\n"],
    [{ LC_CTYPE: "C.UTF-8", LC_COLLATE: "de_DE.UTF-8" }, "X\n"],
    [{ LANG: "en_US.UTF-8", LC_COLLATE: "C" }, "ä\n"],
    [{ LC_ALL: "C.UTF-8", LC_COLLATE: "de_DE.UTF-8" }, "ä\n"],
    [{ LANG: "en_US.UTF-8" }, "X\n"],
  ] as const) {
    for (const script of ["s/[a-z]/X/", "/[a-z]/s/./X/"]) {
      assert.deepEqual(await run(createSedCommand(), [script], "ä\n", undefined, env),
        { exitCode: 0, stdout: expected, stderr: "" });
    }
  }
});

for (const pattern of ["[[.a.]]", "[[=a=]]", "[a]", "[a-z]", "[[:lower:]]"]) {
  test(`sed C collation and case folding preserve in-place backups: ${pattern}`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/edit.txt", Buffer.from("a\nA\n1\n"));
    assert.deepEqual(await run(createSedCommand(), ["-i.bak", `s/${pattern}/X/gI`, "/edit.txt"], "", fs, { LC_ALL: "C" }),
      { exitCode: 0, stdout: "", stderr: "" });
    assert.equal(Buffer.from(await readFuseFile(fs, "/edit.txt")).toString(), "X\nX\n1\n");
    assert.equal(Buffer.from(await readFuseFile(fs, "/edit.txt.bak")).toString(), "a\nA\n1\n");
  });
}
