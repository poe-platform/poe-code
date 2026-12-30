import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { toByteSource } from "safe-bash-contracts";
import { createPagerCommand } from "./index.js";

async function run(t: TestContext, args: string[], env: Record<string, string>, input = Buffer.from("skip\nCafé noir\ntail\n"), file = false, name: "less" | "more" = "less", maxInputBytes = Infinity) {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/input", input);
  let reads = 0;
  const lookup = fs.lookup.bind(fs);
  fs.lookup = async (...values) => { reads++; return lookup(...values); };
  const stdout: Uint8Array[] = [];
  let stderr = "";
  const result = await createPagerCommand(name, { maxInputBytes }).execute({
    command: name, args: [...args, ...(file ? ["/input"] : [])], cwd: "/", env, fs,
    signal: new AbortController().signal,
    stdin: (async function* () { reads++; yield* toByteSource(input); })(),
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  const readCount = reads;
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/input")), input);
  return { exitCode: result.exitCode, stdout: Buffer.concat(stdout), stderr, reads: readCount };
}

// less(1), OPTIONS: LESS is parsed first, accepts flags without a leading dash,
// and terminates string option arguments with '$', not shell quoting.
for (const defaults of ["-N -s", "Ns", "  -Ns  ", "-Pcustom prompt$ -x 4 -z 20 -Ns"]) {
  test(`LESS defaults: ${defaults}`, async t => {
    const result = await run(t, [], { LESS: defaults }, Buffer.from("one\n\n\ntwo\n"));
    assert.deepEqual(result, { exitCode: 0, stdout: Buffer.from("     1  one\n     2  \n     4  two\n"), stderr: "", reads: 1 });
  });
}

for (const defaults of ["-pCafé noir$ -N", "-p Café noir$ -N", "--pattern=Café noir$ -N", "--pattern Café noir$ -N", "-NpCafé noir$", "+/Café noir$ -N", "++/Café noir$ -N"]) {
  test(`LESS preserves spaces in search strings: ${defaults}`, async t => {
    const result = await run(t, ["-n"], { LESS: defaults });
    assert.equal(result.stdout.toString(), "Café noir\ntail\n");
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
  });
}

test("CLI overrides and resets LESS defaults", async t => {
  const result = await run(t, ["-+Nsi", "-p", "TAIL"], { LESS: "Nsi -pCafé noir" });
  assert.equal(result.stdout.toString(), "skip\nCafé noir\ntail\n");
  assert.equal(result.exitCode, 1);
  assert.equal(result.stderr, "less: Pattern not found\n");
});

test("more ignores LESS defaults", async t => {
  assert.equal((await run(t, [], { LESS: "-N -o/log" }, undefined, false, "more")).stdout.toString(), "skip\nCafé noir\ntail\n");
});

for (const defaults of ["-o/log", "-tTAG", "--unknown", "-p"]) {
  test(`invalid LESS defaults fail before input: ${defaults}`, async t => {
    const result = await run(t, [], { LESS: defaults }, undefined, true);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout.length, 0);
    assert.equal(result.reads, 0);
    assert.ok(result.stderr.startsWith("less: "));
  });
}

for (const file of [false, true]) {
  test(`formatted ${file ? "file" : "stdin"} preserves non-UTF-8 bytes`, async t => {
    const input = Buffer.from([0xe9, 10, 10, 10, 0xff, 0]);
    const result = await run(t, ["-Ns"], {}, input, file);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.deepEqual(result.stdout, Buffer.concat([Buffer.from("     1  "), input.subarray(0, 2), Buffer.from("     2  \n     4  "), input.subarray(4)]));
  });
  for (const env of [
    { LESSCHARSET: "latin1", LANG: "en_US.UTF-8" },
    { LESSCHARSET: "iso8859" },
    { LC_ALL: "fr_FR.ISO-8859-1", LC_CTYPE: "C.UTF-8" },
    { LC_CTYPE: "fr_FR.ISO-8859-1", LANG: "en_US.UTF-8" },
    { LANG: "fr_FR.ISO-8859-1" },
  ] satisfies Record<string, string>[]) {
    test(`search decodes ${JSON.stringify(env)} from ${file ? "file" : "stdin"}`, async t => {
      const input = Buffer.from("skip\nCafé noir\ntail\n", "latin1");
      const result = await run(t, ["-p", "Café"], env, input, file);
      assert.equal(result.exitCode, 0);
      assert.equal(result.stderr, "");
      assert.deepEqual(result.stdout, input.subarray(5));
    });
  }
}

test("UTF-8 charset overrides locale without changing output bytes", async t => {
  const result = await run(t, ["-p", "Café"], { LESSCHARSET: "utf-8", LC_ALL: "C" });
  assert.equal(result.stdout.toString(), "Café noir\ntail\n");
  assert.equal(result.exitCode, 0);
});

for (const name of ["less", "more"] as const) {
  for (const [env, found] of [
    [{}, true],
    [{ LC_ALL: "C.utf8" }, true],
    [{ LC_ALL: "C", LC_CTYPE: "C.UTF-8", LANG: "C.UTF-8" }, false],
    [{ LC_ALL: "", LC_CTYPE: "C.UTF-8", LANG: "C" }, true],
    [{ LANG: "C.UTF-8" }, true],
    [{ LC_ALL: "POSIX" }, false],
    [{ LESSCHARSET: "utf-8", LC_ALL: "C" }, name === "less"],
    [{ LESSCHARSET: "latin1", LC_ALL: "C.UTF-8" }, name === "more"],
    [{ LESSCHARDEF: "8bcccbcc18b95.33b.", LC_ALL: "C.UTF-8" }, name === "more"],
  ] satisfies [Record<string, string>, boolean][]) {
    test(`${name} selects search classes with encoding ${JSON.stringify(env)}`, async t => {
      const input = Buffer.concat([Buffer.from("skip\né\n"), Buffer.from([0xff, 0, 10])]);
      const result = await run(t, ["+/^[[:alpha:]]$"], env, input, false, name);
      assert.equal(result.exitCode, found ? 0 : 1);
      assert.equal(result.stderr, found ? "" : `${name}: Pattern not found\n`);
      assert.deepEqual(result.stdout, found ? input.subarray(5) : input);
    });
  }
}

test("Latin-1 preserves C1 characters instead of interpreting Windows-1252", async t => {
  const input = Buffer.from([65, 10, 128, 10]);
  const result = await run(t, ["-p", "\u0080"], { LESSCHARSET: "latin1" }, input);
  assert.equal(result.exitCode, 0);
  assert.deepEqual(result.stdout, input.subarray(2));
});

test("custom byte classification takes precedence over UTF-8 locale", async t => {
  const input = Buffer.from("skip\nCafé\n", "latin1");
  const result = await run(t, ["-p", "Café"], { LESSCHARDEF: "8bcccbcc18b95.33b.", LANG: "C.UTF-8" }, input);
  assert.equal(result.exitCode, 0);
  assert.deepEqual(result.stdout, input.subarray(5));
});

test("unsupported search encodings fail before reading input", async t => {
  const result = await run(t, ["-p", "text"], { LESSCHARSET: "not-a-charset" });
  assert.deepEqual(result, { exitCode: 1, stdout: Buffer.alloc(0), stderr: "less: unsupported character set: not-a-charset\n", reads: 0 });
});

test("environment formatting preserves the input limit", async t => {
  const result = await run(t, [], { LESS: "-N" }, Buffer.from("12345"), false, "less", 4);
  assert.deepEqual(result, { exitCode: 1, stdout: Buffer.alloc(0), stderr: "less: input exceeds maximum size of 4 bytes\n", reads: 1 });
});

// more(1), ENVIRONMENT: LC_ALL, LC_CTYPE and LANG select the character encoding.
// Unlike less, more does not consult LESSCHARSET or LESSCHARDEF.
for (const file of [false, true]) {
  for (const env of [
    { LC_ALL: "fr_FR.ISO-8859-1", LC_CTYPE: "C.UTF-8", LANG: "C.UTF-8" },
    { LC_ALL: "", LC_CTYPE: "fr_FR.ISO-8859-1", LANG: "C.UTF-8" },
    { LANG: "fr_FR.ISO-8859-1", LESSCHARSET: "utf-8" },
    { LANG: "fr_FR.ISO-8859-1", LESSCHARDEF: "8bcccbcc18b95.33b." },
  ] satisfies Record<string, string>[]) {
    test(`more searches ${JSON.stringify(env)} from ${file ? "file" : "stdin"}`, async t => {
      const input = Buffer.concat([Buffer.from("skip\nCafé\n\n\n"), Buffer.from("ÿ\0", "latin1")]);
      const result = await run(t, ["-s", "+/Café"], env, input, file, "more");
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.deepEqual(result.stdout, Buffer.concat([
        Buffer.from(file ? "::::::::::::::\n/input\n::::::::::::::\n" : ""),
        Buffer.from("Café\n\n"), Buffer.from("ÿ\0", "latin1"),
      ]));
    });
  }
  for (const args of [["+2"], ["-s"], ["+/^.$"]]) {
    test(`more ${args.join(" ")} preserves invalid UTF-8 from ${file ? "file" : "stdin"}`, async t => {
      const input = Buffer.from("skip\nÿ\n\n\né\0", "latin1");
      const result = await run(t, args, { LC_ALL: "C" }, input, file, "more");
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.deepEqual(result.stdout, Buffer.concat([
        Buffer.from(file ? "::::::::::::::\n/input\n::::::::::::::\n" : ""),
        args[0] === "-s" ? Buffer.from("skip\nÿ\n\né\0", "latin1") : input.subarray(5),
      ]));
    });
  }
}

test("more uses UTF-8 locale despite less character settings", async t => {
  const result = await run(t, ["+/Café"], { LC_ALL: "C.UTF-8", LESSCHARSET: "latin1", LESSCHARDEF: "8bcccbcc18b95.33b." }, undefined, false, "more");
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout.toString(), "Café noir\ntail\n");
});

test("more locale search preserves the input limit", async t => {
  const result = await run(t, ["+/é"], { LANG: "fr_FR.ISO-8859-1" }, Buffer.from("skip\né", "latin1"), false, "more", 4);
  assert.deepEqual(result, { exitCode: 1, stdout: Buffer.alloc(0), stderr: "more: input exceeds maximum size of 4 bytes\n", reads: 1 });
});
