import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, shellValueFromBytes, toByteSource } from "safe-bash-contracts";
import { createSeqCommand, type SeqCommandsOptions } from "./index.js";

async function run(args: (string | Uint8Array)[], options: SeqCommandsOptions = {}, locale = "C", controller?: AbortController) {
  const values = createCommandArguments(args.map(value => typeof value === "string" ? value : shellValueFromBytes(value)));
  const fs = createMemoryFuseFileSystem();
  const chunks: Buffer[] = [];
  let stderr = "";
  try {
    const result = await createSeqCommand(options).execute({
      command: "seq", args: values.args, argumentValues: values, cwd: "/", env: { LC_ALL: locale },
      fs, stdin: toByteSource(""), signal: controller?.signal ?? new AbortController().signal,
      stdout: { async write(bytes) { chunks.push(Buffer.from(bytes)); controller?.abort("seq stopped"); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    return { ...result, stdout: Buffer.concat(chunks), stderr, chunks };
  } finally { await fs.destroy(); }
}

// Recorded GNU coreutils 9.4, x86_64 Linux/glibc, LC_ALL=C.
// Formatting options select long-double arithmetic, including rounded endpoints.
for (const { operands, floating } of [
  {
    operands: ["18446744073709551616", "1", "18446744073709551622"],
    floating: ["18446744073709551616", "18446744073709551616", "18446744073709551618", "18446744073709551620", "18446744073709551620", "18446744073709551620", "18446744073709551622"],
  },
  {
    operands: ["99999999999999999990", "1", "99999999999999999996"],
    floating: [...Array<string>(4).fill("99999999999999999992"), ...Array<string>(9).fill("100000000000000000000")],
  },
]) {
  for (const { options, separator, exact } of [
    { options: ["-w"], separator: Buffer.from("\n"), exact: false },
    ...["", "::", "é"].map(separator => ({ options: ["-s", separator], separator: Buffer.from(separator), exact: false })),
    { options: ["-f", "%.0f"], separator: Buffer.from("\n"), exact: false },
    { options: [], separator: Buffer.from("\n"), exact: true },
    ...[Buffer.from(","), Buffer.from([0xff])].map(separator => ({ options: ["-s", separator], separator, exact: true })),
  ]) {
    for (const maxChunkBytes of [16384, 7]) {
      test(`seq arithmetic routing ${operands[0]} ${options.map(String).join(" ")} chunk ${maxChunkBytes}`, async () => {
        const numbers = exact ? Array.from({ length: 7 }, (_, index) => String(BigInt(operands[0]!) + BigInt(index))) : floating;
        const result = await run([...options, ...operands], { limits: { maxChunkBytes } });
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        assert.deepEqual(result.stdout, Buffer.concat(numbers.flatMap((number, index) => [index ? separator : Buffer.alloc(0), Buffer.from(number)]).concat(Buffer.from("\n"))));
        assert.ok(result.chunks.every(chunk => chunk.length <= maxChunkBytes));
      });
    }
  }
}

for (const separator of [undefined, ","]) {
  test(`seq preserves arbitrary-size exact integers with separator ${separator}`, async () => {
    const first = 10n ** 81n - 1n;
    const numbers = [first, first + 1n, first + 2n].map(String);
    const result = await run([...(separator === undefined ? [] : ["-s", separator]), numbers[0]!, "1", numbers[2]!]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout.toString(), numbers.join(separator ?? "\n") + "\n");
  });
}

// Byte-exact GNU seq outputs; no native executable is needed to run these tests.
for (const separator of [Buffer.from([0xff]), Buffer.from([0xc3]), Buffer.from([0x80, 0xfe]), Buffer.from("é🙂"), Buffer.from(":"), Buffer.alloc(0)]) {
  for (const option of [["-s", separator], [Buffer.concat([Buffer.from("-s"), separator])], [Buffer.concat([Buffer.from("--separator="), separator])], ["--separator", separator]]) {
    // An empty attached short operand consumes the next argument instead.
    if (separator.length === 0 && option.length === 1 && option[0]!.length === 2) continue;
    for (const { operands, numbers } of [
      { operands: ["1", "3"], numbers: ["1", "2", "3"] },
      { operands: ["1", "0.5", "2"], numbers: ["1.0", "1.5", "2.0"] },
      { operands: ["3", "-1", "1"], numbers: ["3", "2", "1"] },
    ]) {
      test(`seq separator ${separator.toString("hex")} ${String(option[0])} ${operands.join(" ")}`, async () => {
        const result = await run([...option, ...operands]);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        assert.deepEqual(result.stdout, Buffer.concat(numbers.flatMap((number, index) => [index ? separator : Buffer.alloc(0), Buffer.from(number)]).concat(Buffer.from("\n"))));
      });
    }
  }
}

for (const flag of ["-f", "-fattached", "--format", "--format="]) {
  test(`seq raw format affixes and escaped percent with ${flag}`, async () => {
    const format = Buffer.concat([Buffer.from([0xff]), Buffer.from("é%%[%'.1f]%%"), Buffer.from([0xfe])]);
    const option = flag === "-fattached" ? [Buffer.concat([Buffer.from("-f"), format])]
      : flag.endsWith("=") ? [Buffer.concat([Buffer.from(flag), format])] : [flag, format];
    const result = await run([...option, "1234.5", "0.5", "1235.5"], {}, "fr_FR.UTF-8");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(result.stdout, Buffer.concat(["1\u202f234,5", "1\u202f235,0", "1\u202f235,5"].flatMap(number => [Buffer.from([0xff]), Buffer.from(`é%[${number}]%`), Buffer.from([0xfe, 10])])));
  });
}

for (const format of [false, true]) {
  test(`seq raw bytes cross output chunks (format=${format})`, async () => {
    const args = format ? ["-f", Buffer.from([0xff, 37, 103, 0xfe])] : ["-s", Buffer.from([0xff])];
    const result = await run([...args, "1", "10000"]);
    const expected = Buffer.concat(Array.from({ length: 10000 }, (_, index) => format
      ? Buffer.concat([Buffer.from([0xff]), Buffer.from(String(index + 1)), Buffer.from([0xfe, 10])])
      : Buffer.concat([Buffer.from(String(index + 1)), Buffer.from([index === 9999 ? 10 : 0xff])])));
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.stdout, expected);
    assert.ok(result.chunks.length > 1);
    assert.ok(result.chunks.every(chunk => chunk.length <= 16384));
  });

  test(`seq raw bytes respect exact output limits and small chunks (format=${format})`, async () => {
    const args = format ? ["-f", Buffer.from([0xff, 37, 103, 0xfe]), "1", "2"] : ["-s", Buffer.from([0xff]), "1", "3"];
    const expected = Buffer.from(format ? "ff31fe0aff32fe0a" : "31ff32ff330a", "hex");
    const result = await run(args, { limits: { maxOutputBytes: expected.length, maxChunkBytes: 2, maxRecordBytes: 4 } });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.stdout, expected);
    assert.ok(result.chunks.every(chunk => chunk.length <= 2));
    const limited = await run(args, { limits: { maxOutputBytes: expected.length - 1 } });
    assert.equal(limited.exitCode, 1);
    assert.match(limited.stderr, /output limit exceeded/u);
    assert.ok(limited.stdout.length < expected.length);
  });

  test(`seq raw output remains cancellable (format=${format})`, async () => {
    const args = format ? ["-f", Buffer.from([0xff, 37, 103, 0xfe])] : ["-s", Buffer.from([0xff])];
    await assert.rejects(run([...args, "1", "1000000"], {}, "C", new AbortController()), reason => reason === "seq stopped");
  });
}

test("seq counts raw format literals in record limits", async () => {
  const result = await run(["-f", Buffer.from([0xff, 37, 103, 0xfe]), "100", "100"], { limits: { maxRecordBytes: 4 } });
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /record limit exceeded/u);
  assert.equal(result.stdout.length, 0);
});
