import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createQrencodeCommand, type QrencodeLimits } from "./index.js";

async function run(args: string[], limits: Partial<QrencodeLimits> = {}) {
  const fs = createMemoryFuseFileSystem();
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const result = await createQrencodeCommand({ limits }).execute({
    command: "qrencode", args: createCommandArguments(args).args, cwd: "/", env: {}, fs,
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr.push(bytes.slice()); } }
  });
  return { ...result, fs, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr).toString() };
}

// Exact SVG stdout recorded from qrencode/libqrencode 4.1.1, with PNG support.
const cases: readonly (readonly [readonly string[], string])[] = [
  [[], "adfdb438bbc827e6fc951b4bca9dd1901181097a7f6c8a8a6b2ea173d5b857db"],
  [["--inline"], "228e67a7fab2aaae89f15b29e41ed313ff259de263e42b853477da08be5186d4"],
  [["--rle"], "62b55e5bc8f069fb85a29613c574f6f51711442e184483d3495ec4f349ce4f08"],
  [["--svg-path"], "1416490a3c1678d048a63d94a2475b96d02f79a49a277f7cbe42e0749cf4a2b3"],
  [["--inline", "--rle", "--svg-path"], "79cbd3ef78d1cf82ddab0e6cc9f5c4e7d2ff42334f30c874f7d366db9074aa31"],
  [["--rle", "--foreground=A1B2C380", "--background=12345640"], "adabee0198b050d7963b3b0f7d2a3df435bcb07e0fec06fbdfe56ce6ee5649cd"],
  [["--svg-path", "--foreground=A1B2C380", "--background=12345640"], "b9b99b4bb9c1c1f35208741f3009a92fff3a2f1d9200f4664e9c11cf378c2ab9"]
];

for (const [flags, hash] of cases) {
  test(`SVG reference: ${flags.join(" ") || "default rectangles"}`, async () => {
    const result = await run(["-t", "SVG", "--micro", "-s", "2", "-m", "1", ...flags, "12345"]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(createHash("sha256").update(result.stdout).digest("hex"), hash);
  });
}

// qrencode 4.1.1 physical dimensions at float32 rounding boundaries.
for (const [args, length, width] of [
  [["--micro", "-s", "6", "-m", "2", "-d", "72", "12345"], "3.17", 15],
  [["-v", "1", "-s", "2", "-m", "3", "-d", "72", "TEST"], "1.90", 27],
  [["--micro", "-s", "5", "-m", "0", "-d", "20", "12345"], "6.99", 11]
] as const) {
  for (const flags of [[], ["--inline", "--rle", "--svg-path"]]) {
    test(`SVG physical size: ${[...flags, ...args].join(" ")}`, async () => {
      const result = await run(["-t", "SVG", ...flags, ...args]);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.ok(result.stdout.toString().includes(
        `<svg width="${length}cm" height="${length}cm" viewBox="0 0 ${width} ${width}"`
      ));
    });
  }
}

test("SVG controls preserve file output and output budgets", async () => {
  const args = ["-t", "SVG", "--inline", "--rle", "--svg-path", "--micro", "-s", "2", "-m", "1", "12345"];
  const result = await run(["-o", "/code.svg", ...args]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout.length, 0);
  const svg = await readFuseFile(result.fs, "/code.svg");
  assert.deepEqual(Buffer.from(svg), (await run(args)).stdout);
  for (const limits of [{ maxMemoryBytes: 64 }, { maxOutputBytes: 100 }]) {
    const failed = await run(["-o", "/code.svg", ...args], limits);
    assert.equal(failed.exitCode, 1);
    assert.ok(failed.stderr.includes("exceeds"));
    assert.equal(failed.stdout.length, 0);
    await assert.rejects(readFuseFile(failed.fs, "/code.svg"), { code: "ENOENT" });
  }
});

test("SVG controls leave other renderers unchanged and reject attached values", async () => {
  const flags = ["--inline", "--rle", "--svg-path"];
  for (const type of ["ASCII", "EPS", "PNG"]) {
    const args = ["-t", type, "-o", "-", "--micro", "12345"];
    const baseline = await run(args), result = await run([...flags, ...args]);
    assert.equal(baseline.exitCode, 0, baseline.stderr);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(result.stdout, baseline.stdout);
  }
  for (const flag of flags) {
    const result = await run([`${flag}=yes`, "-t", "SVG", "12345"]);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stderr, `qrencode: option '${flag}' doesn't allow an argument\nTry "qrencode --help" for more information.\n`);
    assert.equal(result.stdout.length, 0);
  }
});
