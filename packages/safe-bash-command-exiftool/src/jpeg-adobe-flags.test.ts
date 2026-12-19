import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, evalSyncExiftool } from "./command.js";
import { editJpeg, inspectJpeg } from "./jpeg.js";
import { Resources } from "./resources.js";
import { createExiftoolArguments } from "./sdk.js";

const signal = new AbortController().signal;
function jpeg(flags0: number, flags1: number, length = 12): Uint8Array {
  const header = [65, 100, 111, 98, 101, 0, 100, flags0 >>> 8, flags0 & 255, flags1 >>> 8, flags1 & 255, 0];
  return new Uint8Array([255, 216, 255, 238, 0, length + 2, ...header.slice(0, length), 255, 217]);
}

// ExifTool 13.59 JPEG.pm Adobe table and ExifTool.pm DecodeBits: unknown bits use [n].
test("Adobe APP14 flags select exact text and numeric values through the command and SDK", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    for (const [flags0, flags1, printed0, printed1] of [
      [0, 0, "(none)", "(none)"],
      [32768, 0, "Encoded with Blend=1 downsampling", "(none)"],
      [32769, 258, "[0], Encoded with Blend=1 downsampling", "[1], [8]"],
    ] as const) {
      const input = jpeg(flags0, flags1);
      await writeFuseFile(fs, "/a.jpg", input);
      for (const numeric of [false, true]) {
        for (const [name, expected] of [["APP14Flags0", numeric ? flags0 : printed0], ["APP14Flags1", numeric ? flags1 : printed1]] as const) {
          let stdout = "", stderr = "";
          const result = await createExiftoolCommand().execute({
            command: "exiftool", args: ["-s3", ...(numeric ? ["-n"] : []), "-" + name, "/a.jpg"],
            fs, cwd: "/", env: {}, signal, stdin: (async function* () {})(),
            stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
            stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
          });
          assert.deepEqual({ ...result, stdout, stderr }, { exitCode: 0, stdout: expected + "\n", stderr: "" });
          const carrier = createExiftoolArguments({ files: ["/a.jpg"], format: "json", numeric, tags: [name] }, { signal });
          assert.deepEqual(JSON.parse(evalSyncExiftool(undefined, carrier.args, () => input)!), [{ SourceFile: "/a.jpg", [name]: expected }]);
        }
      }
      assert.equal(evalSyncExiftool(input, ["-s3", "-Adobe:APP14Flags0#", "-Adobe:APP14Flags1#", "-"]), `${flags0}\n${flags1}\n`);
      assert.deepEqual(await readFuseFile(fs, "/a.jpg"), input);
    }
  } finally { await fs.destroy(); }
});

test("Adobe flags are absent without the signature and remain read only", () => {
  const unrelated = jpeg(32768, 258); unrelated[6] = 0;
  const otherMarker = jpeg(32768, 258); otherMarker[3] = 239;
  for (const input of [new Uint8Array([255, 216, 255, 217]), unrelated, otherMarker]) {
    assert.equal(evalSyncExiftool(input, ["-s3", "-APP14Flags0", "-APP14Flags1", "-"]), "");
    assert.deepEqual(JSON.parse(evalSyncExiftool(input, ["-j", "-APP14Flags0", "-APP14Flags1", "-"])!), [{ SourceFile: "-" }]);
  }
  for (const name of ["APP14Flags0", "APP14Flags1"]) {
    assert.throws(() => editJpeg(jpeg(0, 0), [{ name, operation: "set", value: "0" }], { signal }), /Tag write not yet supported/);
  }
});

test("Adobe flags validate header bounds and retain resource limits and cancellation", () => {
  for (let length = 5; length < 12; length++) {
    assert.deepEqual(inspectJpeg(jpeg(0, 0, length), { signal }).tags.filter(tag => tag.name.startsWith("APP14Flags")), []);
  }
  const badLength = jpeg(0, 0); badLength[5] = 255;
  assert.throws(() => inspectJpeg(badLength, { signal }), /Truncated JPEG segment/);
  const input = jpeg(32768, 258);
  const resources = new Resources({ signal });
  const tags = inspectJpeg(input, resources).tags.filter(tag => tag.name.startsWith("APP14Flags"));
  assert.ok(tags.every(tag => tag.group === "Adobe"));
  assert.deepEqual(tags.map(({ name, value, offset }) => ({ name, value, offset })), [
    { name: "APP14Flags0", value: "32768", offset: 13 },
    { name: "APP14Flags1", value: "258", offset: 15 },
  ]);
  for (const [kind, limit] of [["input", "maxInputBytes"], ["decoded", "maxDecodedBytes"], ["retained", "maxRetainedBytes"], ["work", "maxWork"]] as const) {
    assert.throws(() => inspectJpeg(input, { signal, [limit]: (kind === "input" ? input.length : resources.usage[kind]) - 1 }), /budget exceeded/);
  }
  const reason = new Error("cancel Adobe read");
  assert.throws(() => inspectJpeg(input, { signal: AbortSignal.abort(reason) }), error => error === reason);
});
