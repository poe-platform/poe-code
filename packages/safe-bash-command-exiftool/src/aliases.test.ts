import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { createCommandArguments } from "safe-bash-contracts/command";
import { parseArguments } from "./arguments.js";
import { createExiftoolCommand, type ExiftoolCommandOptions } from "./command.js";
import { exiftoolLimits } from "./resources.js";
import { fixture } from "../tests/fixtures.js";

// ExifTool 13.59 CLI Option Overview; long option names are case-insensitive.
const aliases = [
  ["-binary", "-b"], ["-forcePrint", "-f"], ["-duplicates", "-a"],
  ["-short", "-s"], ["-veryShort", "-S"], ["-table", "-T"],
  ["-xmlFormat", "-X"], ["--printConv", "-n"],
] as const;

for (const [long, short] of aliases) {
  test(long + " parses like " + short + " including mixed case and literal operands", () => {
    for (const alias of [long, long.toUpperCase()]) {
      const rest = ["-Title", "-MissingTag", "--", "-binary", "--printConv"];
      assert.deepEqual(parseArguments([alias, ...rest], exiftoolLimits), parseArguments([short, ...rest], exiftoolLimits));
    }
  });
}

test("long short-output options preserve repetition, ordering and short-flag case", () => {
  for (const [long, short] of [
    [["-short", "-short", "-short"], ["-s", "-s", "-s"]],
    [["-s", "-short"], ["-s", "-s"]],
    [["-veryShort", "-short"], ["-S", "-s"]],
    [["-short", "-veryShort"], ["-s", "-S"]],
    [["-short", "-duplicates", "--printConv", "-forcePrint"], ["-s", "-a", "-n", "-f"]],
  ] as const) {
    assert.deepEqual(parseArguments([...long, "a.png"], exiftoolLimits), parseArguments([...short, "a.png"], exiftoolLimits));
  }
  assert.equal(parseArguments(["-xmlFormat", "-x", "Title", "a.png"], exiftoolLimits).xml, true);
  assert.equal(parseArguments(["-p", "$Title", "a.png"], exiftoolLimits).template, "$Title");
  assert.deepEqual(parseArguments(["-P", "$Title", "a.png"], exiftoolLimits).files, ["$Title", "a.png"]);
});

test("parameterized aliases consume exactly the same value as their short forms", () => {
  for (const [long, short] of [["-printFormat", "-p"], ["-out", "-o"]] as const) {
    for (const value of ["--", "-@", "value"]) {
      assert.deepEqual(parseArguments([long.toUpperCase(), value, "a.png"], exiftoolLimits), parseArguments([short, value, "a.png"], exiftoolLimits));
    }
    assert.throws(() => parseArguments(["a.png", long], exiftoolLimits), /Missing argument/);
  }
});

async function invoke(args: string[], fs = createMemoryFuseFileSystem(), options?: ExiftoolCommandOptions) {
  const carrier = createCommandArguments(args);
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const cleanups: (() => void | Promise<void>)[] = [];
  try {
    const result = await createExiftoolCommand(options).execute({
      command: "exiftool", args: carrier.args, argumentValues: carrier, fs, signal: new AbortController().signal, cwd: "/", env: {},
      stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout.push(new Uint8Array(bytes)); } },
      stderr: { async write(bytes) { stderr.push(new Uint8Array(bytes)); } },
      registerCleanup(cleanup) { cleanups.push(cleanup); },
    });
    return { ...result, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
  } finally { for (const cleanup of cleanups) await cleanup(); }
}

test("PNG extraction aliases reuse short-form output and read the source once", async () => {
  const fs = createMemoryFuseFileSystem();
  const png = fixture("first", "second");
  await writeFuseFile(fs, "/-binary", png);
  const read = fs.read.bind(fs);
  let bytesRead = 0;
  fs.read = async (...args) => { const bytes = await read(...args); bytesRead += bytes.length; return bytes; };
  for (const [long, short] of aliases) {
    const rest = ["-Title", "-ColorType", "-MissingTag", "--", "-binary"];
    const control = await invoke([short, ...rest], fs);
    assert.equal(control.exitCode, 0, control.stderr);
    assert.notEqual(control.stdout, "");
    bytesRead = 0;
    assert.deepEqual(await invoke([long.toUpperCase(), ...rest], fs), control, long);
    assert.equal(bytesRead, png.length, long);
  }
  assert.deepEqual(await readFuseFile(fs, "/-binary"), png);
});

test("parameterized aliases protect option-looking values during argument-file expansion", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/a.png", fixture("Hello"));
  for (const value of ["-@", "--"]) {
    const result = await invoke(["-PRINTFORMAT", value, "a.png"], fs);
    assert.deepEqual(result, { exitCode: 0, stdout: value + "\n", stderr: "" });
  }
  const copy = await invoke(["-OUT", "-@", "a.png"], fs);
  assert.equal(copy.exitCode, 0, copy.stderr);
  assert.deepEqual(await readFuseFile(fs, "/-@"), await readFuseFile(fs, "/a.png"));
});

test("aliases retain argument admission and output/work bounds", async () => {
  assert.throws(() => parseArguments(["-binary", "a.png"], { ...exiftoolLimits, maxArguments: 1 }), /argument count exceeded/);
  assert.throws(() => parseArguments(["-binary", "a.png"], { ...exiftoolLimits, maxDecodedBytes: 20 }), /argument decoded budget exceeded/);
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/a.png", fixture("Hello"));
  for (const flag of ["-b", "-binary"]) {
    for (const limits of [{ maxOutputBytes: 1 }, { maxWork: 1 }]) {
      await assert.rejects(invoke([flag, "-Title", "a.png"], fs, { limits }), /budget exceeded/);
    }
  }
});
