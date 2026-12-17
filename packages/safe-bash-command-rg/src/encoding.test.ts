import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { toByteSource, type ByteSource } from "safe-bash-contracts";
import { createRgCommand, type RgCommandsOptions } from "./index.js";

async function search(args: string[], input: Uint8Array, options: RgCommandsOptions = {}, chunks?: ByteSource) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", input);
  const output: Uint8Array[] = [];
  let stderr = "";
  try {
    const result = await createRgCommand(options).execute({ command: "rg", args, cwd: "/", env: {}, fs,
      stdin: chunks ?? toByteSource(input), signal: new AbortController().signal,
      stdout: { async write(bytes) { output.push(bytes.slice()); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/input")), Buffer.from(input), "search must not rewrite the source");
    return { exitCode: result.exitCode, stdout: Buffer.concat(output), stderr };
  } finally { await fs.destroy(); }
}

// ripgrep 14.1.1 encoding contract: BOM detection precedes binary detection,
// transcoded output/offsets are UTF-8; auto without a BOM preserves bytes.
const cases: [string, string[], Uint8Array, string | Uint8Array, number][] = [
  ["UTF-16LE BOM", ["-n", "café"], Buffer.from("\ufeffcafé\n", "utf16le"), "1:café\n", 0],
  ["UTF-16BE BOM", ["-n", "café"], Buffer.from("\ufeffcafé\n", "utf16le").swap16(), "1:café\n", 0],
  ["UTF-8 BOM", ["^hello"], Buffer.from("\ufeffhello\n"), "hello\n", 0],
  ["only the initial BOM is stripped", ["-Eutf-8", "hello"], Buffer.from("\ufeff\ufeffhello\n"), "\ufeffhello\n", 0],
  ["explicit LE", ["-E", "utf-16le", "hello"], Buffer.from("hello\n", "utf16le"), "hello\n", 0],
  ["explicit BE", ["--encoding=utf-16be", "hello"], Buffer.from("hello\n", "utf16le").swap16(), "hello\n", 0],
  ["legacy encoding", ["-Ewindows-1252", "café"], Uint8Array.of(99, 97, 102, 233, 10), "café\n", 0],
  ["BOM overrides selected encoding", ["-Ewindows-1252", "café"], Buffer.from("\ufeffcafé\n", "utf16le"), "café\n", 0],
  ["transcoded byte offset", ["-b", "hello"], Buffer.from("\ufeffé\nhello\n", "utf16le"), "3:hello\n", 0],
  ["multiline", ["-Uo", "hello\\nworld"], Buffer.from("\ufeffhello\nworld\n", "utf16le"), "hello\nworld\n", 0],
  ["none preserves BOM", ["--encoding=none", "hello"], Buffer.from("\ufeffhello\n"), Buffer.from("\ufeffhello\n"), 0],
  ["none disables detection", ["--encoding=none", "hello"], Buffer.from("\ufeffhello\n", "utf16le"), "", 1],
  ["no-encoding restores detection", ["-Enone", "--no-encoding", "hello"], Buffer.from("\ufeffhello\n", "utf16le"), "hello\n", 0],
  ["UTF-8 BOM preserves invalid bytes", ["x"], Uint8Array.of(239, 187, 191, 255, 120, 10), Uint8Array.of(255, 120, 10), 0],
  ["explicit UTF-8 replaces invalid bytes", ["-Eutf-8", "x"], Uint8Array.of(255, 120, 10), "�x\n", 0],
  ["raw non-UTF-8", ["hello"], Uint8Array.of(255, 104, 101, 108, 108, 111, 10), Uint8Array.of(255, 104, 101, 108, 108, 111, 10), 0],
  ["plain UTF-8", ["hello"], Buffer.from("hello\n"), "hello\n", 0],
];
for (const [name, args, input, output, exitCode] of cases) test(`rg encoding: ${name}`, async () => {
  for (const path of ["/input", "-"]) {
    assert.deepEqual(await search([...args, path], input), { exitCode, stdout: Buffer.from(output), stderr: "" });
  }
});

test("rg detects split BOMs and decodes split UTF-16 code units", async () => {
  const input = Buffer.from("\ufeffhello 🦀\n", "utf16le");
  let closed = false;
  const chunks = (async function* () { try { for (const byte of input) yield Uint8Array.of(byte); } finally { closed = true; } })();
  assert.deepEqual(await search(["hello", "-"], input, {}, chunks), { exitCode: 0, stdout: Buffer.from("hello 🦀\n"), stderr: "" });
  assert.equal(closed, true);
});

test("rg rejects invalid encoding labels and limits raw and transcoded bytes", async () => {
  const invalid = await search(["--encoding=not-an-encoding", "x", "-"], Buffer.from("x\n"));
  assert.equal(invalid.exitCode, 2);
  assert.match(invalid.stderr, /encoding/);
  for (const [input, maxFileBytes] of [[Buffer.from("\ufeffx\n", "utf16le"), 5], [Uint8Array.of(233, 233, 10), 4]] as const) {
    const result = await search(["-Ewindows-1252", ".", "-"], input, { maxFileBytes });
    assert.equal(result.exitCode, 2);
    assert.match(result.stderr, /byte limit/);
  }
});

test("rg handles short BOM input and closes decoded stdin on early exit", async () => {
  for (const input of [Uint8Array.of(255, 254), Uint8Array.of(254, 255)]) {
    assert.deepEqual(await search(["x", "-"], input), { exitCode: 1, stdout: Buffer.alloc(0), stderr: "" });
  }
  let closed = false;
  const input = Buffer.from("x\n");
  const chunks = (async function* () {
    try {
      yield input;
      assert.fail("quiet search must stop after the first decoded match");
    } finally { closed = true; }
  })();
  assert.deepEqual(await search(["-q", "x", "-"], input, {}, chunks), { exitCode: 0, stdout: Buffer.alloc(0), stderr: "" });
  assert.equal(closed, true);
});

test("rg propagates cancellation while decoding input", async () => {
  const controller = new AbortController();
  const reason = new Error("stop decoding");
  let closed = false;
  const fs = createMemoryFuseFileSystem();
  const stdin = (async function* () {
    try {
      yield Buffer.from("\ufeffhello", "utf16le");
      controller.abort(reason);
      yield Uint8Array.of(10, 0);
    } finally { closed = true; }
  })();
  try {
    await assert.rejects(async () => createRgCommand().execute({ command: "rg", args: ["hello", "-"], cwd: "/", env: {}, fs,
      stdin, signal: controller.signal, stdout: { async write() {} }, stderr: { async write() {} },
    }), error => error === reason);
    assert.equal(closed, true);
  } finally { await fs.destroy(); }
});
