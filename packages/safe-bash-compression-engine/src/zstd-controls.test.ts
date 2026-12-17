import assert from "node:assert/strict";
import test from "node:test";
import { parseOptions } from "./options.js";
import { boundedCodec } from "./bounded-codec.js";
import { CodecReader } from "./codec.js";

async function transform(input: Uint8Array, args: string[]) {
  const signal = new AbortController().signal;
  const options = parseOptions("zstd", args);
  const reader = new CodecReader((async function* () { yield input; })(), signal);
  const chunks: Uint8Array[] = [];
  try {
    for await (const chunk of boundedCodec(reader, { ...options, format: "zstd" }, signal)) chunks.push(chunk);
    return Buffer.concat(chunks);
  } finally { await reader.close(); }
}

test("Zstd memory spellings and binary size suffixes match the 1.5.7 CLI", () => {
  for (const args of [["-M2KiB"], ["-M", "2KB"], ["--memory=2K"], ["--memlimit", "2048"], ["--memlimit-decompress=2KiB"]]) {
    assert.equal(parseOptions("zstd", args).zstd!.memory, 2048);
  }
  for (const suffix of ["K", "KB", "Ki", "KiB", "M", "MB", "Mi", "MiB"]) {
    const size = suffix.startsWith("K") ? 1024 : 1048576;
    const options = parseOptions("zstd", [`--stream-size=1${suffix}`, `--size-hint=1${suffix}`]);
    assert.equal(options.zstd!.streamSize, size);
    assert.equal(options.zstd!.sizeHint, size);
  }
  for (const value of ["", "-1", "1G", "1.5M", "1k", "4294967296", "4096M"]) {
    assert.throws(() => parseOptions("zstd", [`--memory=${value}`]));
  }
});

test("Zstd advanced parameters and exact decoder memory limits preserve round trips", async () => {
  const input = Buffer.from("abcdefgh".repeat(512));
  const frame = await transform(input, ["--zstd=wlog=11,hlog=10,clog=10,slog=1,mml=4,tlen=16,strat=1"]);
  assert.equal(frame[5], 8, "recorded v1.5.7 window descriptor for 2 KiB");
  assert.deepEqual(await transform(frame, ["-d", "-M2K"]), input);
  await assert.rejects(transform(frame, ["-d", "--memory=2047"]));
  await assert.rejects(transform(frame, ["-d", "--long=10"]));
  assert.deepEqual(await transform(frame, ["-d", "--long=11"]), input);
  assert.deepEqual(await transform(frame, ["-d"]), input);
  assert.deepEqual(await transform(frame, ["-d", "-M0"]), input);
});

test("Zstd suffixed stream pledge reaches the codec and rejects a size mismatch", async () => {
  const input = Buffer.alloc(1024, 97);
  const frame = await transform(input, ["--stream-size=1KiB", "--size-hint=1KB"]);
  assert.deepEqual(await transform(frame, ["-d"]), input);
  await assert.rejects(transform(input, ["--stream-size=2K"]));
});

test("Zstd long parameter names and LDM controls round trip with ordered overrides", async () => {
  const input = Buffer.from("abcdefgh".repeat(512));
  for (const parameters of [
    "windowLog=11,hashLog=10,chainLog=10,searchLog=1,minMatch=4,targetLength=16,strategy=1",
    "wlog=11,lhlog=10,lmml=64,lblog=3,lhrlog=4",
    "windowLog=11,ldmHashLog=10,ldmMinMatch=64,ldmBucketSizeLog=3,ldmHashRateLog=4",
  ]) {
    const frame = await transform(input, ["--long=12", `--zstd=${parameters}`]);
    assert.equal(frame[5], 8);
    assert.deepEqual(await transform(frame, ["-d", "--long=10", "-M2K"]), input);
    assert.deepEqual(await transform(frame, ["-d", "--zstd=wlog=11"]), input);
  }
  for (const parameters of ["wlog=31", "hlog=99", "strat=99", "ovlog=1"]) {
    await assert.rejects(transform(input, [`--zstd=${parameters}`]));
  }
});
