import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, evalSyncExiftool, type ExiftoolCommandOptions } from "./command.js";
import { encodeLatin } from "./latin.js";
import { Resources } from "./resources.js";
import { pngChunk } from "./png.js";
import { createExiftoolArguments } from "./sdk.js";

const signal = new AbortController().signal;
const cafe = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000f695458745469746c650000000000636166c3a9596630080000000b49444154789c6360000200000500017a5eab3f0000000049454e44ae426082", "hex");
function unicodePng(value: string): Uint8Array {
  return Buffer.concat([cafe.subarray(0, 33), pngChunk("iTXt", new TextEncoder().encode("Title\0\0\0\0\0" + value)), cafe.subarray(60)]);
}
async function invoke(args: readonly string[], input = cafe, options?: ExiftoolCommandOptions, executionSignal = signal) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/a.png", input);
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const result = await createExiftoolCommand(options).execute({ command: "exiftool", args, fs, cwd: "/", env: {}, signal: executionSignal,
    stdin: (async function* () {})(),
    stdout: { async write(bytes) { stdout.push(new Uint8Array(bytes)); } },
    stderr: { async write(bytes) { stderr.push(new Uint8Array(bytes)); } },
  });
  assert.deepEqual(await readFuseFile(fs, "/a.png"), new Uint8Array(input));
  return { ...result, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr).toString() };
}

// ExifTool 13.59 -L/-latin selects Windows Latin1 (cp1252), not ISO-8859-1.
for (const flags of [["-L"], ["-latin"], ["-LATIN"], ["-charset", "latin"]]) {
  test("Windows Latin1 bytes: " + flags.join(" "), async () => {
    assert.deepEqual(await invoke([...flags, "-s3", "-Title", "a.png"]), {
      exitCode: 0, stdout: Buffer.from("636166e90a", "hex"), stderr: "",
    });
    const result = await invoke([...flags, "-s3", "-Title", "a.png"], Buffer.from(unicodePng("€ ‘café’")));
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout.toString("hex"), "802091636166e9920a");
  });
}

test("default and explicit UTF-8, JSON and XML preserve Unicode", async () => {
  for (const flags of [[], ["-L", "-charset", "UTF8"]]) {
    assert.equal((await invoke([...flags, "-s3", "-Title", "a.png"])).stdout.toString("hex"), "636166c3a90a");
  }
  for (const flags of [["-j"], ["-j", "-l"], ["-X"]]) {
    const ordinary = await invoke([...flags, "-Title", "a.png"]);
    assert.equal(ordinary.exitCode, 0, ordinary.stderr);
    assert.deepEqual(await invoke(["-L", ...flags, "-Title", "a.png"]), ordinary);
  }
});

test("Latin1 reaches CSV, argument, tabular and binary text output", async () => {
  for (const [flag, expected] of [["-csv", "SourceFile,Title\na.png,café\n"], ["-args", "-Title=café\n"], ["-T", "café\n"], ["-b", "café"]]) {
    const result = await invoke(["-L", flag!, "-Title", "a.png"]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.stdout, Buffer.from(expected!, "latin1"));
  }
});

test("Latin1 SDK emits the same bytes and sync execution defers byte output", async () => {
  const { args } = createExiftoolArguments({ files: ["a.png"], tags: ["Title"], style: "values", latin: true }, { signal });
  assert.equal((await invoke(args)).stdout.toString("hex"), "636166e90a");
  assert.equal(evalSyncExiftool(cafe, ["-L", "-s3", "-Title", "-"]), undefined);
  assert.match(evalSyncExiftool(cafe, ["-L", "-j", "-Title", "-"])!, /café/);
});

test("Latin1 preserves finite command bounds and abort reasons", async () => {
  const args = ["-L", "-s3", "-Title", "a.png"];
  for (const limit of ["maxWork", "maxDecodedBytes", "maxRetainedBytes", "maxOutputBytes"] as const) {
    await assert.rejects(invoke(args, cafe, { limits: { [limit]: 1 } }), /(?:budget|bytes) exceeded/);
  }
  const reason = new Error("cancel Latin1 extraction");
  await assert.rejects(invoke(args, cafe, undefined, AbortSignal.abort(reason)), error => error === reason);
});


test("Latin1 encoding charges cumulative scans and allocation and propagates abort", () => {
  const text = "café € 水😀";
  const resources = new Resources({ signal });
  assert.equal(Buffer.from(encodeLatin(text, resources)).toString("hex"), "636166e92080203f3f");
  for (const [kind, limit] of [["work", "maxWork"], ["decoded", "maxDecodedBytes"], ["retained", "maxRetainedBytes"], ["output", "maxOutputBytes"]] as const) {
    const bounded = new Resources({ signal, [limit]: resources.usage[kind] });
    bounded.admit(kind, 1);
    assert.throws(() => encodeLatin(text, bounded), /budget exceeded/);
  }
  const controller = new AbortController();
  const cancelled = new Resources({ signal: controller.signal });
  const reason = new Error("cancel Latin1 encoding");
  controller.abort(reason);
  assert.throws(() => encodeLatin(text, cancelled), error => error === reason);
});
