import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource, type CommandContext } from "safe-bash-contracts";
import { createSedCommand, type SedCommandsOptions } from "./index.js";

async function run(args: string[], input = "", settings: SedCommandsOptions = {}, invoke?: CommandContext["invoke"], files: Record<string, string> = {}) {
  const fs = createMemoryFuseFileSystem();
  for (const [path, text] of Object.entries(files)) await writeFuseFile(fs, path, new TextEncoder().encode(text));
  const values = createCommandArguments(args);
  let stdout = "", stderr = "";
  const result = await createSedCommand(settings).execute({
    command: "sed", args: values.args, argumentValues: values, cwd: "/", env: {}, fs,
    stdin: toByteSource(input), signal: new AbortController().signal,
    stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
    stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
    ...(invoke ? { invoke } : {}),
  });
  return { ...result, stdout, stderr, fs };
}

// Recorded GNU sed 4.9 output; reference processes are never run by these tests.
for (const [script, expected] of [
  ["R /read", "a\nX\nb\nYc\n"],
  ["R /read\nR /read", "a\nX\nYb\nc\n"],
  ["R /read\nd", "X\nY"],
  ["2R /read", "a\nb\nX\nc\n"],
  ["r /read", "a\nX\nYb\nX\nYc\nX\nY"],
  ["2r /read", "a\nb\nX\nYc\n"],
  ["1,2r /read", "a\nX\nYb\nX\nYc\n"],
  ["/a/,/b/r /read", "a\nX\nYb\nX\nYc\n"],
  ["1,2!r /read", "a\nb\nc\nX\nY"],
  ["1,2r /missing", "a\nb\nc\n"],
  ["R /missing", "a\nb\nc\n"],
] as const) test(`sed file reads: ${script}`, async () => {
  const result = await run([script], "a\nb\nc\n", {}, undefined, { "/read": "X\nY" });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, expected);
  assert.equal(result.stderr, "");
});

test("sed R rewinds when processing files separately", async () => {
  const result = await run(["-s", "R /read", "/one", "/two"], "", {}, undefined, { "/read": "X\nY\n", "/one": "a\n", "/two": "b\n" });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "a\nX\nb\nX\n");
});

for (const [script, input, expected] of [
  ["N;W /out", "a\nb\n", "a\n"],
  ["N;w /out", "a\nb\n", "a\nb\n"],
  ["W /out", "a", "a"],
  ["2W /out", "a\n", ""],
] as const) test(`sed file writes: ${script} ${JSON.stringify(input)}`, async () => {
  const result = await run([script], input, {}, undefined, { "/out": "old" });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, input);
  assert.equal(result.stderr, "");
  assert.equal(new TextDecoder().decode(await readFuseFile(result.fs, "/out")), expected);
});

for (const script of ["v", "v 4.0", "v 4.9", "1v 4.0"]) test(`sed version requirement: ${script}`, async () => {
  const result = await run([script], "a\n");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "a\n");
  assert.equal(result.stderr, "");
});

// GNU sed 4.9 compares version strings, including digit runs and suffixes.
for (const version of ["4.09.1", "4.8a", "3.8a", "4.9", "4.09", "04.99", "4.0999999999999999999999999", "3.9999999999999999999999999"]) test(`sed accepts version ${version}`, async () => {
  const result = await run([`v ${version};s/a/b/`], "a\n");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "b\n");
  assert.equal(result.stderr, "");
});

for (const version of ["999", "4.9.0", "4.10", "4.9a", "40", "4.9007199254740993", "4a"]) test(`sed rejects version ${version} before file writes`, async () => {
  const result = await run([`W /out\n2v ${version}`], "a\n", {}, undefined, { "/out": "old" });
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /newer version/);
  assert.equal(result.stdout, "");
  assert.equal(new TextDecoder().decode(await readFuseFile(result.fs, "/out")), "old");
});

for (const [args, expected] of [
  [["N;s/^b/X/M"], "a\nX\n"],
  [["N;s/a$/X/m"], "X\nb\n"],
  [["N;s/./X/gM"], "X\nX\n"],
  [["N;s/[^x]/X/gm"], "X\nX\n"],
  [["-n", "N;/^B/IMp"], "a\nb\n"],
  [["-n", "N;/^B/MIp"], "a\nb\n"],
  [["N;s/^b/X/M;s//Y/"], "a\nX\n"],
  [["N;s/a.b/X/"], "X\n"],
] as const) test(`sed multiline: ${args.join(" ")}`, async () => {
  const result = await run([...args], "a\nb\n");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, expected);
  assert.equal(result.stderr, "");
});

for (const [script, input, shell, output, expected] of [
  ["e", "printf Y\n", "printf Y", "Y", "Y\n"],
  ["e", "printf Y\n", "printf Y", "Y\n\n", "Y\n\n"],
  ["e printf Y", "x\n", "printf Y", "Y", "Yx\n"],
  ["e printf '%s' \\x", "x\n", "printf '%s' x", "x", "xx\n"],
  ["s/x/printf Y/e", "x\n", "printf Y", "Y", "Y\n"],
  ["s/x/printf Y/pe", "x\n", "printf Y", "Y", "printf Y\nY\n"],
  ["s/x/printf Y/ep", "x\n", "printf Y", "Y", "Y\nY\n"],
  ["s/x/printf Y/ee", "x\n", "printf Y", "Y", "Y\n"],
  ["s/x/printf Y/e;s/Y/Z/", "x\n", "printf Y", "Y", "Z\n"],
  ["s/x/printf Y/;s/Y/Z/e", "x\n", "printf Z", "Z", "Z\n"],
] as const) test(`sed evaluates through the virtual shell: ${script}`, async () => {
  let calls = 0;
  const result = await run([script], input, {}, async (name, args, options) => {
    calls++;
    assert.equal(name, "sh");
    assert.deepEqual(args, ["-c", shell]);
    assert.ok(options?.signal);
    await options!.stdout!.write(new TextEncoder().encode(output));
    await options!.stderr!.write(new TextEncoder().encode("child diagnostic\n"));
    return { exitCode: 7 };
  });
  assert.equal(calls, 1);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, expected);
  assert.equal(result.stderr, "child diagnostic\n");
});

// GNU sed 4.9 explicit e text normalization, before sh interprets the command.
for (const [source, decoded] of [
  ["\\q", "q"], ["\\x41", "A"], ["\\x4", "\x04"],
  ["\\o101", "A"], ["\\d65", "A"], ["\\cA", "\x01"],
  ["\\n", "\n"], ["\\t", "\t"], ["\\a", "\x07"], ["\\b", "b"],
  ["\\f", "\f"], ["\\r", "\r"], ["\\v", "\v"],
  ["\\\\", "\\"], ["\\\\q", "\\q"], ["hello", "hello"], ["é😀", "é😀"],
  ["\\x414", "A4"], ["\\o1011", "A1"], ["\\d0654", "A4"],
  ["\\d321", "A"], ["\\o501", "A"], ["\\ca", "\x01"],
  ["\\x", "x"], ["\\o", "o"], ["\\d", "d"],
  ["\\x5cn", "\\n"], ["\\o134t", "\\t"], ["\\\\x41", "\\x41"],
] as const) for (const route of ["inline", "file", "pattern"] as const) {
  test(`sed e escapes ${route}: ${JSON.stringify(source)}`, async () => {
    const command = `printf '<%s>' '${source}'`;
    const script = route === "pattern" ? "e\np" : `e ${command}`;
    const argument = route === "pattern" ? source : decoded;
    let calls = 0;
    const result = await run(route === "file" ? ["-n", "-f", "/program"] : ["-n", "-e", script],
      route === "pattern" ? `${command}\n` : "row\n", {}, async (name, args, options) => {
        calls++;
        assert.equal(name, "sh");
        assert.deepEqual(args, ["-c", `printf '<%s>' '${argument}'`]);
        await options!.stdout!.write(new TextEncoder().encode(`<${argument}>`));
        return { exitCode: 0 };
      }, route === "file" ? { "/program": `${script}\n` } : {});
    assert.equal(calls, 1);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, `<${argument}>${route === "pattern" ? "\n" : ""}`);
    assert.equal(result.stderr, "");
  });
}

for (const route of ["inline", "file"] as const) for (const backslashes of [1, 2, 3]) {
  test(`sed e physical newline after ${backslashes} backslashes, ${route}`, async () => {
    const script = `e printf '<%s>' '${"\\".repeat(backslashes)}\n'`;
    let calls = 0;
    const result = await run(route === "file" ? ["-n", "-f", "/program"] : ["-n", "-e", script], "row\n", {},
      async (name, args, options) => {
        calls++;
        assert.equal(name, "sh");
        const argument = backslashes === 1 ? "\n" : "\\\n";
        assert.deepEqual(args, ["-c", `printf '<%s>' '${argument}'`]);
        await options!.stdout!.write(new TextEncoder().encode(`<${argument}>`));
        return { exitCode: 0 };
      }, route === "file" ? { "/program": `${script}\n` } : {});
    assert.equal(calls, backslashes === 2 ? 0 : 1);
    assert.equal(result.exitCode, backslashes === 2 ? 1 : 0, result.stderr);
    assert.equal(result.stdout, backslashes === 2 ? "" : backslashes === 1 ? "<\n>" : "<\\\n>");
    if (backslashes === 2) assert.match(result.stderr, /unsupported sed command/);
    else assert.equal(result.stderr, "");
  });
}

test("sed does not evaluate an unmatched substitution", async () => {
  const result = await run(["s/x/printf Y/e"], "a\n", {}, async () => { assert.fail("unexpected child"); });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "a\n");
});

test("sed requires virtual invocation for e", async () => {
  const result = await run(["e"], "printf Y\n");
  assert.notEqual(result.exitCode, 0);
  assert.match(result.stderr, /virtual.*invocation/);
});

test("sed bounds captured shell output", async () => {
  const result = await run(["e"], "x\n", { maxBufferBytes: 64 }, async (_name, _args, options) => {
    await options!.stdout!.write(new Uint8Array(65).fill(120));
    return { exitCode: 0 };
  });
  assert.notEqual(result.exitCode, 0);
  assert.match(result.stderr, /buffer limit/);
});

for (const script of ["R /read", "1,2r /read"]) test(`sed bounds file reads: ${script}`, async () => {
  const result = await run([script], "x\n", { maxBufferBytes: 64 }, undefined, { "/read": "a".repeat(65) });
  assert.notEqual(result.exitCode, 0);
  assert.match(result.stderr, /limit/);
});

for (const [args, input, expected] of [
  [["-z", "N;s/^b/X/M"], "a\0b\0", "a\0X\0"],
  [["-z", "s/^b/X/M"], "a\nb\0", "a\nb\0"],
  [["-z", "N;s/./X/gM"], "a\0b\0", "X\0X\0"],
  [["-z", "R /read"], "a\0b\0", "a\0X\0b\0Y"],
] as const) test(`sed zero-delimited GNU extension: ${args.join(" ")}`, async () => {
  const result = await run([...args], input, {}, undefined, { "/read": "X\0Y" });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, expected);
  assert.equal(result.stderr, "");
});

test("sed W writes only the first zero-delimited record", async () => {
  const result = await run(["-z", "N;W /out"], "a\0b\0");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(new TextDecoder().decode(await readFuseFile(result.fs, "/out")), "a\0");
});

test("sed e retains newlines in zero-delimited mode", async () => {
  const result = await run(["-z", "e"], "printf X\0", {}, async (_name, _args, options) => {
    await options!.stdout!.write(new TextEncoder().encode("X\n\n"));
    return { exitCode: 0 };
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "X\n\n\0");
});

for (const script of ["R /read", "W /out", "v", "e", "s/x/y/e", "s/x/y/M", "/x/Mp"]) test(`sed POSIX mode rejects ${script}`, async () => {
  const result = await run(["--posix", script], "x\n");
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.notEqual(result.stderr, "");
});

// Recorded GNU sed 4.9 exit statuses, including its unsigned -1 sentinel.
for (const command of ["q", "Q"]) for (const [status, exitCode] of [
  ["", 0], ["7", 7], ["255", 255], ["256", 0], ["257", 1], ["999", 231],
  ["4294967294", 254], ["4294967295", 0], ["4294967296", 0], ["9007199254740993", 1],
] as const) test(`sed ${command} ${status} truncates the exit status`, async () => {
  const result = await run([`${command} ${status}`], "a\nb\n");
  assert.equal(result.exitCode, exitCode, result.stderr);
  assert.equal(result.stdout, command === "q" ? "a\n" : "");
  assert.equal(result.stderr, "");
});

for (const script of ["1,2r /read", "q 256", "Q 256"]) test(`sed POSIX mode rejects ${script}`, async () => {
  const result = await run(["--posix", script], "a\nb\n");
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.notEqual(result.stderr, "");
});

for (const [status, display, exitCode] of [["257", "q 257", 1], ["4294967295", "q", 0]] as const) test(`sed debug retains parsed quit status ${status}`, async () => {
  const result = await run(["--debug", `q ${status}`], "a\n");
  assert.equal(result.exitCode, exitCode);
  assert.equal(result.stdout, `SED PROGRAM:\n  ${display}\nINPUT:   'STDIN' line 1\nPATTERN: a\nCOMMAND: ${display}\na\n`);
  assert.equal(result.stderr, "");
});
