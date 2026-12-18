import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource, type ByteSource, type ByteSink, type CommandContext } from "safe-bash-contracts";
import { createDateCommand, type DateCommandsOptions } from "./index.js";
import { evalSyncDate } from "./date.js";

async function run(stdin: ByteSource, options: DateCommandsOptions = {}, sink?: ByteSink, file?: Uint8Array, inputBudget?: CommandContext["inputBudget"]) {
  const fs = createMemoryFuseFileSystem();
  if (file) await writeFuseFile(fs, "/dates", file);
  const values = createCommandArguments(["-f", file ? "/dates" : "-", "+%s"]);
  let stdout = "", stderr = "";
  const result = await createDateCommand({ clock: () => Date.UTC(2024, 0, 2, 12), ...options }).execute({
    command: "date", args: values.args, argumentValues: values, cwd: "/", env: {}, fs, stdin,
    signal: new AbortController().signal, ...(inputBudget ? { inputBudget } : {}),
    stdout: sink ?? { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr };
}

// GNU coreutils 9.4 date.c passes each getline record to gnulib's
// parse_datetime2 as a NUL-terminated string; LF still delimits records.
for (const [name, input, expected] of [
  ["valid prefix", "@0\0ignored\n@1\n", { exitCode: 0, stdout: "0\n1\n", stderr: "" }],
  ["empty prefix", "\0@99\n@1\n", { exitCode: 0, stdout: "1704153600\n1\n", stderr: "" }],
  ["invalid prefix", "bad\0@0\n@1\n", { exitCode: 1, stdout: "1\n", stderr: "date: unsupported or invalid date: bad\n" }],
  ["unterminated record", "@0\0ignored\0@99", { exitCode: 0, stdout: "0\n", stderr: "" }],
] as const) {
  test(`date file mode parses the ${name} before NUL`, async () => {
    const bytes = new TextEncoder().encode(input);
    assert.deepEqual(await run(toByteSource(bytes)), expected);
    assert.equal(evalSyncDate(["-f", "-", "+%s"], undefined, undefined, undefined, undefined, bytes), undefined);
  });
}

test("date reads NUL prefixes from virtual files", async () => {
  const bytes = new TextEncoder().encode("@0\0ignored\n@1\n");
  assert.deepEqual(await run(toByteSource(""), {}, undefined, bytes), { exitCode: 0, stdout: "0\n1\n", stderr: "" });
  assert.equal(evalSyncDate(["-f", "/dates", "+%s"], undefined, undefined, () => bytes), undefined);
});

test("date accounts the full record including NUL suffix before parsing", async () => {
  for (const end of ["", "\n"]) {
    let closed = false;
    const source = async function* () {
      try {
        yield new TextEncoder().encode("@0\0");
        yield new TextEncoder().encode("ééé" + end);
        if (end) assert.fail("read beyond the oversized record");
      } finally { closed = true; }
    };
    await assert.rejects(run(source(), { limits: { maxArgumentBytes: 8 } }), { code: "EFBIG" });
    assert.ok(closed);
    assert.deepEqual(await run(toByteSource("@0\0ééé" + end), { limits: { maxArgumentBytes: 9 } }),
      { exitCode: 0, stdout: "0\n", stderr: "" });
  }
});

test("date preserves backpressure across chunked NUL records", async () => {
  let written = "", closed = false;
  const source = async function* () {
    try {
      yield new TextEncoder().encode("@0");
      yield new TextEncoder().encode("\0ignored\n");
      assert.equal(written, "0\n");
      yield new TextEncoder().encode("@1\n");
      assert.equal(written, "0\n1\n");
    } finally { closed = true; }
  };
  assert.equal((await run(source(), {}, { async write(bytes) {
    await Promise.resolve();
    written += new TextDecoder().decode(bytes);
  } })).exitCode, 0);
  assert.ok(closed);
});

test("date rejects an oversized incomplete line before pulling its suffix", async () => {
  let pulls = 0, closed = false;
  const source = async function* () {
    try {
      pulls++; yield new TextEncoder().encode("        ");
      pulls++; yield new TextEncoder().encode("        ");
      pulls++; yield new TextEncoder().encode("@0\n");
    } finally { closed = true; }
  };
  await assert.rejects(run(source(), { limits: { maxArgumentBytes: 8 } }), {
    code: "EFBIG", message: "EFBIG: time-env date input line limit exceeded",
  });
  assert.equal(pulls, 2);
  assert.equal(closed, true);
});

test("date accepts exact-limit split records and unbounded input", async () => {
  for (const maximum of [8, Infinity]) {
    for (const ending of ["", "\n"]) {
      const source = async function* () {
        yield new TextEncoder().encode("@0  ");
        yield new TextEncoder().encode("    " + ending);
      };
      assert.deepEqual(await run(source(), { limits: { maxArgumentBytes: maximum } }),
        { exitCode: 0, stdout: "0\n", stderr: "" });
    }
  }
});

test("date closes NUL input when the output sink fails", async () => {
  let closed = false;
  const failure = new Error("sink failed");
  const source = async function* () {
    try {
      yield new TextEncoder().encode("@0\0ignored\n");
      assert.fail("read after sink failure");
    } finally { closed = true; }
  };
  await assert.rejects(run(source(), {}, { async write() { throw failure; } }), error => error === failure);
  assert.ok(closed);
});

test("date accounts whole chunks against the input budget before parsing NUL prefixes", async () => {
  const checked: number[] = [];
  const failure = new Error("input budget exceeded");
  let closed = false;
  const source = async function* () {
    try {
      yield new TextEncoder().encode("@0\0");
      yield new TextEncoder().encode("ignored\n");
      assert.fail("read after input budget failure");
    } finally { closed = true; }
  };
  await assert.rejects(run(source(), {}, undefined, undefined, { maxBytes: 10, check(total) {
    checked.push(total);
    if (total > 10) throw failure;
  } }), error => error === failure);
  assert.deepEqual(checked, [3, 11]);
  assert.ok(closed);
});
