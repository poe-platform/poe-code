import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, type ExiftoolCommandOptions } from "./command.js";
import { createExiftoolArguments } from "./sdk.js";
import { inspectNetpbm } from "./netpbm.js";
import { Resources } from "./resources.js";

const signal = new AbortController().signal;
const encode = (text: string) => new TextEncoder().encode(text);

async function invoke(bytes: Uint8Array, args: readonly string[], options?: ExiftoolCommandOptions, executionSignal = signal) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/image.pnm", bytes);
  let stdout = "", stderr = "";
  const cleanups: (() => void | Promise<void>)[] = [];
  try {
    const result = await createExiftoolCommand(options).execute({
      command: "exiftool", args: [...args, "image.pnm"], fs, cwd: "/", env: {}, signal: executionSignal,
      stdin: (async function* () {})(),
      stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
      registerCleanup(cleanup) { cleanups.push(cleanup); },
    });
    assert.deepEqual(await readFuseFile(fs, "/image.pnm"), bytes);
    return { ...result, stdout, stderr };
  } finally { for (const cleanup of cleanups) await cleanup(); }
}

for (const [magic, maxval, size] of [["P4", "", 24], ["P5", "255\n", 192], ["P6", "255\n", 576]] as const) {
  test(`${magic} filtered dimensions preserve selector order and JSON numbers`, async () => {
    const header = encode(`${magic}\n# dimensions\r\n16 # width\n\t12\n${maxval}`);
    const bytes = new Uint8Array(header.length + size);
    bytes.set(header);
    assert.deepEqual(await invoke(bytes, ["-s", "-ImageWidth", "-ImageHeight"]), {
      exitCode: 0, stdout: "ImageWidth                      : 16\nImageHeight                     : 12\n", stderr: "",
    });
    assert.deepEqual(await invoke(bytes, ["-s3", "-ImageHeight", "-ImageWidth"]), {
      exitCode: 0, stdout: "12\n16\n", stderr: "",
    });
    const args = createExiftoolArguments({ files: ["image.pnm"], tags: ["ImageHeight", "ImageWidth"], format: "json" }, { signal }).args;
    const result = await invoke(bytes, args.slice(0, -1));
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), [{ SourceFile: "image.pnm", ImageHeight: 12, ImageWidth: 16 }]);
  });
}

test("Netpbm validates header tokens and bounds comment and whitespace scans", async () => {
  for (const header of ["P4", "P4x16 12\n", "P4\n16", "P4\n# unterminated", "P4\n0 12\n", "P4\n-16 12\n", "P4\n16x 12\n", "P4\n16 1.2\n", "P4\n9007199254740992 12\n", "P5\n16 12\n", "P5\n16 12\n0\n", "P6\n16 12\n65536\n"]) {
    const result = await invoke(encode(header), ["-j", "-ImageWidth"]);
    assert.equal(result.exitCode, 1, header);
    assert.deepEqual(JSON.parse(result.stdout), []);
    assert.ok(result.stderr.includes("Netpbm"), result.stderr);
  }
  const header = "P4\n#" + "x".repeat(65525) + "\n16 12\n";
  assert.equal(encode(header).length, 65536);
  assert.equal((await invoke(encode(header), ["-s3", "-ImageWidth"])).stdout, "16\n");
  for (const padding of ["#" + "x".repeat(65536), " ".repeat(65536)]) {
    const result = await invoke(encode("P4\n" + padding + "\n16 12\n"), ["-j"]);
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes("header exceeds 64 KiB"));
  }
});

test("Netpbm stops at the header delimiter regardless of raster content or length", () => {
  for (const header of ["P4\n16 12\n", "P5\r\n16\t12\r\n# maxval\r65535\n", "P6\n16\f12\v255\n"]) {
    const usages = ["", "#" + "9".repeat(65536), " \nP6\n999 999\n255\n"].map(raster => {
      const resources = new Resources({ signal });
      const tags = inspectNetpbm(encode(header + raster), resources, false);
      assert.deepEqual(tags.slice(0, 2).map(tag => tag.value), ["16", "12"]);
      assert.equal(tags.some(tag => tag.name === "ImageSize"), false);
      return resources.usage;
    });
    assert.deepEqual(usages[0], usages[1]);
    assert.deepEqual(usages[0], usages[2]);
    for (const [kind, limit] of [["work", "maxWork"], ["decoded", "maxDecodedBytes"], ["retained", "maxRetainedBytes"]] as const) {
      assert.throws(() => inspectNetpbm(encode(header), new Resources({ signal, [limit]: usages[0]![kind] - 1 }), false), /budget exceeded/);
    }
  }
});

test("Netpbm extraction preserves input, work, memory, output limits and cancellation", async () => {
  const bytes = encode("P6\n16 12\n255\n");
  const args = ["-s3", "-ImageWidth", "-ImageHeight"];
  assert.equal((await invoke(bytes, args, { limits: { maxInputBytes: bytes.length } })).stdout, "16\n12\n");
  for (const limits of [{ maxInputBytes: bytes.length - 1 }, { maxWork: 1 }, { maxDecodedBytes: 1 }, { maxRetainedBytes: 1 }, { maxOutputBytes: 1 }]) {
    await assert.rejects(invoke(bytes, args, { limits }), /exceeded/);
  }
  await assert.rejects(invoke(bytes, args, undefined, AbortSignal.abort(new Error("cancelled"))), /cancelled/);
});

test("Netpbm metadata remains read-only", async () => {
  for (const assignment of ["-ImageWidth=20", "-Title=Changed", "-all="]) {
    const result = await invoke(encode("P6\n16 12\n255\n"), [assignment]);
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes("writer not yet supported"), result.stderr);
  }
});
