import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, evalSyncExiftool } from "./command.js";
import { inspectJpeg } from "./jpeg.js";
import { Resources } from "./resources.js";
import { createExiftoolArguments } from "./sdk.js";

const signal = new AbortController().signal;
function jpeg(version: number, marker = 0xee, length = 12): Uint8Array {
  const payload = [65, 100, 111, 98, 101, version >>> 8, version & 255, 0, 0, 0, 0, 0].slice(0, length);
  return new Uint8Array([255, 216, 255, marker, 0, payload.length + 2, ...payload, 255, 217]);
}

// ExifTool 13.59 JPEG.pm Adobe: unsigned big-endian int16 at payload offset 5.
test("Adobe DCTEncodeVersion returns exact text and numeric JSON through command and SDK", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    for (const version of [0, 100, 0x1234, 65535]) {
      const input = jpeg(version);
      await writeFuseFile(fs, "/a.jpg", input);
      for (const numeric of [false, true]) {
        let stdout = "", stderr = "";
        const result = await createExiftoolCommand().execute({ command: "exiftool",
          args: ["-s3", ...(numeric ? ["-n"] : []), "-DCTEncodeVersion", "/a.jpg"],
          fs, cwd: "/", env: {}, signal, stdin: (async function* () {})(),
          stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        assert.deepEqual({ ...result, stdout, stderr }, { exitCode: 0, stdout: version + "\n", stderr: "" });
        const carrier = createExiftoolArguments({ files: ["/a.jpg"], numeric, format: "json", tags: ["DCTEncodeVersion"] }, { signal });
        assert.deepEqual(JSON.parse(evalSyncExiftool(undefined, carrier.args, () => input)!), [{ SourceFile: "/a.jpg", DCTEncodeVersion: version }]);
      }
    }
  } finally { await fs.destroy(); }
});

test("Adobe version requires APP14 signature and a complete header", () => {
  assert.equal(evalSyncExiftool(jpeg(100), ["-s3", "-Adobe:DCTEncodeVersion#", "-"]), "100\n");
  const wrongSignature = jpeg(100); wrongSignature[6] = 0;
  for (const input of [new Uint8Array([255, 216, 255, 217]), jpeg(100, 0xed), wrongSignature]) {
    assert.equal(evalSyncExiftool(input, ["-s3", "-DCTEncodeVersion", "-"]), "");
    assert.deepEqual(JSON.parse(evalSyncExiftool(input, ["-j", "-DCTEncodeVersion", "-"])!), [{ SourceFile: "-" }]);
  }
  for (let length = 5; length < 12; length++) {
    assert.throws(() => inspectJpeg(jpeg(100, 0xee, length), { signal }), /Truncated Adobe JPEG header/);
  }
  const truncated = jpeg(100); truncated[5] = 255;
  assert.throws(() => inspectJpeg(truncated, { signal }), /Truncated JPEG segment/);
});

test("Adobe version preserves resource admission and cancellation without pixel decoding", () => {
  const input = jpeg(100);
  const resources = new Resources({ signal });
  resources.admit("input", input.length);
  assert.equal(inspectJpeg(input, resources).tags.find(tag => tag.name === "DCTEncodeVersion")?.value, "100");
  for (const [kind, limit] of [["input", "maxInputBytes"], ["decoded", "maxDecodedBytes"], ["retained", "maxRetainedBytes"], ["work", "maxWork"]] as const) {
    assert.throws(() => inspectJpeg(input, { signal, [limit]: resources.usage[kind] - 1 }), /budget exceeded/);
  }
  const reason = new Error("cancel Adobe read");
  assert.throws(() => inspectJpeg(input, { signal: AbortSignal.abort(reason) }), error => error === reason);
});
