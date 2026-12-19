import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { fixture } from "../tests/fixtures.js";
import { createExiftoolCommand, evalSyncExiftool } from "./command.js";
import { editPng, inspectPng, pngChunk } from "./png.js";
import { Resources } from "./resources.js";
import { createExiftoolArguments } from "./sdk.js";

const signal = new AbortController().signal;
function withOffset(data: Uint8Array): Uint8Array {
  const base = fixture();
  return new Uint8Array(Buffer.concat([base.subarray(0, 33), pngChunk("oFFs", data), base.subarray(33)]));
}

test("PNG ImageOffset retains units in values, numeric output and SDK JSON", async () => {
  // ExifTool 13.59 PNG.pm oFFs ValueConv uses unsigned NNC and any nonzero unit is microns.
  for (const [x, y, unit, expected] of [
    [17, 91, 0, "17, 91 (pixels)"],
    [17, 91, 1, "17, 91 (microns)"],
    [0xffffffff, 0x80000000, 255, "4294967295, 2147483648 (microns)"],
  ] as const) {
    const data = new Uint8Array(9), view = new DataView(data.buffer);
    view.setUint32(0, x); view.setUint32(4, y); data[8] = unit;
    const input = withOffset(data);
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/a.png", input);
    for (const args of [["-s3", "-ImageOffset", "a.png"], ["-s3", "-n", "-ImageOffset", "a.png"]]) {
      let stdout = "", stderr = "";
      const result = await createExiftoolCommand().execute({ command: "exiftool", args,
        fs, cwd: "/", env: {}, signal, stdin: (async function* () {})(),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.deepEqual({ ...result, stdout, stderr }, { exitCode: 0, stdout: expected + "\n", stderr: "" });
    }
    for (const numeric of [false, true]) {
      const carrier = createExiftoolArguments({ files: ["a.png"], tags: ["ImageOffset"], numeric, format: "json" }, { signal });
      assert.deepEqual(JSON.parse(evalSyncExiftool(undefined, carrier.args, () => input)!), [{ SourceFile: "a.png", ImageOffset: expected }]);
    }
    assert.deepEqual(await readFuseFile(fs, "/a.png"), input);
    const tag = inspectPng(input, { signal }).tags.find(tag => tag.name === "ImageOffset");
    assert.equal(tag?.value, expected);
    assert.equal(tag.group, "PNG");
    assert.equal(tag.offset, 41);
    assert.equal(tag.chunkType, "oFFs");
    input.fill(0);
    assert.deepEqual(tag.raw, data);
  }
});

test("absent ImageOffset produces no fabricated value and remains read only", () => {
  assert.equal(evalSyncExiftool(undefined, ["-s3", "-ImageOffset", "a.png"], () => fixture()), "");
  assert.deepEqual(JSON.parse(evalSyncExiftool(undefined, ["-j", "-ImageOffset", "a.png"], () => fixture())!), [{ SourceFile: "a.png" }]);
  const input = withOffset(new Uint8Array([0, 0, 0, 17, 0, 0, 0, 91, 0]));
  const edited = editPng(input, [{ name: "Title", operation: "set", value: "Changed" }], { signal });
  assert.deepEqual(edited.subarray(33, 54), input.subarray(33, 54));
  assert.throws(() => editPng(input, [{ name: "ImageOffset", operation: "set", value: "0, 0 (pixels)" }], { signal }), /Tag write not yet supported/);
});

test("PNG oFFs preserves chunk validation, resource bounds and cancellation", () => {
  for (const length of [0, 8, 10]) assert.throws(() => inspectPng(withOffset(new Uint8Array(length)), { signal }), /oFFs length/);
  const input = withOffset(new Uint8Array(9));
  const corrupt = input.slice(); corrupt[41] = 1;
  assert.throws(() => inspectPng(corrupt, { signal }), /CRC/);
  const truncated = input.slice(); new DataView(truncated.buffer).setUint32(33, input.length);
  assert.throws(() => inspectPng(truncated, { signal }), /truncated/);
  const resources = new Resources({ signal });
  inspectPng(input, resources);
  for (const [kind, limit] of [["decoded", "maxDecodedBytes"], ["retained", "maxRetainedBytes"], ["work", "maxWork"]] as const) {
    assert.throws(() => inspectPng(input, { signal, [limit]: resources.usage[kind] - 1 }), /budget exceeded/);
  }
  const reason = new Error("cancel oFFs");
  assert.throws(() => inspectPng(input, { signal: AbortSignal.abort(reason) }), error => error === reason);
});
