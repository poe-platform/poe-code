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

// util-linux 2.40.2 more.c env_argscan splits MORE on space, tab and newline,
// then parses it before argv. Operands from MORE are discarded. Output follows
// this package's documented noninteractive selection and formatting contract.
for (const [defaults, args, output] of [
  ["+2", [], "Café noir\ntail\n"],
  ["+/tail", [], "tail\n"],
  ["+/tail$", [], "tail\n"],
  ["+2", ["+3"], "tail\n"],
  ["+/missing", ["+2"], "Café noir\ntail\n"],
  ["+3", ["+/Caf"], "Café noir\ntail\n"],
  [" \t-n 20\n+2  ", [], "Café noir\ntail\n"],
  ["-p +2", [], "Café noir\ntail\n"],
  ["/ignored -s", [], "skip\nCafé noir\ntail\n"],
  ["-- +3", ["+2"], "Café noir\ntail\n"],
] satisfies [string, string[], string][]) {
  test(`MORE defaults ${JSON.stringify(defaults)} with argv ${args.join(" ")}`, async t => {
    const result = await run(t, args, { MORE: defaults }, undefined, false, "more");
    assert.deepEqual(result, { exitCode: 0, stdout: Buffer.from(output), stderr: "", reads: 1 });
  });
}

for (const file of [false, true]) {
  test(`MORE squeezes ${file ? "file" : "stdin"} without changing other bytes`, async t => {
    const input = Buffer.from([0xe9, 10, 10, 10, 0xff, 0]);
    const result = await run(t, [], { MORE: "-s", LESS: "-N" }, input, file, "more");
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.deepEqual(result.stdout, Buffer.concat([
      Buffer.from(file ? "::::::::::::::\n/input\n::::::::::::::\n" : ""),
      Buffer.from([0xe9, 10, 10, 0xff, 0]),
    ]));
  });
}

for (const [defaults, stderr] of [
  ["--unknown", "more: unsupported option: --unknown\n"],
  ["-n", "more: numeric value required after -n\n"],
  ["--lines=65536", "more: numeric value required after --lines\n"],
]) {
  test(`invalid MORE defaults fail before input: ${defaults}`, async t => {
    const result = await run(t, [], { MORE: defaults! }, undefined, true, "more");
    assert.deepEqual(result, { exitCode: 1, stdout: Buffer.alloc(0), stderr, reads: 0 });
  });
}

test("less ignores MORE defaults", async t => {
  const result = await run(t, [], { MORE: "--unknown" });
  assert.deepEqual(result, { exitCode: 0, stdout: Buffer.from("skip\nCafé noir\ntail\n"), stderr: "", reads: 1 });
});

test("MORE formatting preserves the input limit", async t => {
  const result = await run(t, [], { MORE: "-s" }, Buffer.from("12345"), false, "more", 4);
  assert.deepEqual(result, { exitCode: 1, stdout: Buffer.alloc(0), stderr: "more: input exceeds maximum size of 4 bytes\n", reads: 1 });
});
