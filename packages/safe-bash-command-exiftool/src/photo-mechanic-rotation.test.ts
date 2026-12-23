import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolArguments, createExiftoolCommand, evalSyncExiftool } from "./index.js";
import { editJpeg, inspectJpeg } from "./jpeg.js";
import { Resources, ResourceLimitError } from "./resources.js";

const signal = new AbortController().signal;
const fixture = JSON.parse(await readFile(new URL("./fixtures/photo-mechanic-rotation.json", import.meta.url), "utf8")) as {
  cases: { name: string; args: string[]; files: Record<string, string>; expected: { code: number; stdout: string; stderr: string } }[];
};
const input = Buffer.from(fixture.cases[0]!.files["news.jpg"]!, "hex");

for (const item of fixture.cases) {
  test(`Photo Mechanic ${item.name} matches recorded ExifTool output`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      const bytes = Buffer.from(item.files["news.jpg"]!, "hex");
      await writeFuseFile(fs, "/news.jpg", bytes);
      let stdout = "", stderr = "";
      const result = await createExiftoolCommand({ limits: {} }).execute({ command: "exiftool", args: item.args,
        fs, cwd: "/", env: {}, signal, stdin: (async function* () {})(),
        stdout: { async write(chunk) { stdout += Buffer.from(chunk).toString("hex"); } },
        stderr: { async write(chunk) { stderr += Buffer.from(chunk).toString("hex"); } },
      });
      assert.deepEqual({ code: result.exitCode, stdout, stderr }, item.expected);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/news.jpg")), bytes);
      await assert.rejects(readFuseFile(fs, "/news.jpg_original"));
    } finally { await fs.destroy(); }
  });
}

test("Photo Mechanic Rotation shares SDK display, raw and grouped selection", () => {
  for (const rotation of [0, 1, 2, 3, -1, 4]) {
    const bytes = Buffer.from(input);
    bytes.writeInt32BE(rotation, bytes.length - 16);
    for (const numeric of [false, true]) {
      const carrier = createExiftoolArguments({ files: ["news.jpg"], tags: ["PhotoMechanic:Rotation"], format: "json", numeric }, { signal });
      assert.deepEqual(JSON.parse(evalSyncExiftool(undefined, carrier.args, () => bytes)!),
        [{ SourceFile: "news.jpg", Rotation: numeric ? rotation : rotation >= 0 && rotation <= 3 ? rotation * 90 : `Unknown (${rotation})` }]);
    }
    assert.deepEqual(JSON.parse(evalSyncExiftool(undefined, ["-j", "-G1", "-Rotation#", "news.jpg"], () => bytes)!),
      [{ SourceFile: "news.jpg", "PhotoMechanic:Rotation": rotation }]);
  }
});

test("Photo Mechanic Rotation leaves EXIF Orientation and dimensions independent", () => {
  const bytes = editJpeg(input, [{ name: "Orientation", value: "6", numeric: true, operation: "set" }], { signal });
  assert.deepEqual(JSON.parse(evalSyncExiftool(undefined,
    ["-j", "-n", "-Rotation", "-Orientation", "-ImageWidth", "-ImageHeight", "news.jpg"], () => bytes)!),
  [{ SourceFile: "news.jpg", Rotation: 1, Orientation: 6, ImageWidth: 8, ImageHeight: 8 }]);
  assert.deepEqual(Buffer.from(bytes.subarray(-21)), input.subarray(-21));
});

test("Photo Mechanic accepts padded and extended-length records and skips unrelated datasets", () => {
  const records = Buffer.from([0x1c, 1, 216, 0, 4, 0, 0, 0, 2, 0x1c, 2, 215, 0, 4, 0, 0, 0, 7,
    0x1c, 2, 216, 0x80, 1, 4, 0, 0, 0, 3, 0, 0, 0]);
  const footer = Buffer.from(input.subarray(-12));
  footer.writeUInt32BE(records.length);
  const bytes = Buffer.concat([input.subarray(0, -21), records, footer]);
  const tag = inspectJpeg(bytes, { signal }).tags.find(tag => tag.name === "Rotation");
  assert.equal(tag?.value, "3");
  assert.equal(tag?.printValue, "270");
  assert.equal(tag?.group, "PhotoMechanic");
});

test("JPEG data without a Photo Mechanic footer does not produce Rotation", () => {
  for (const bytes of [input.subarray(0, -21), Buffer.concat([input.subarray(0, -1), Buffer.from([0])])]) {
    assert.equal(inspectJpeg(bytes, { signal }).tags.some(tag => tag.name === "Rotation"), false);
  }
});

test("Photo Mechanic rejects out-of-bounds trailers and truncated datasets", () => {
  for (const [offset, value] of [[input.length - 12, 0x7fffffff], [input.length - 12, 0xffffffff]] as const) {
    const bytes = Buffer.from(input);
    bytes.writeUInt32BE(value, offset);
    assert.throws(() => inspectJpeg(bytes, { signal }), /PhotoMechanic/);
  }
  for (const [offset, value] of [[input.length - 17, 5], [input.length - 18, 0x80], [input.length - 21, 0]] as const) {
    const bytes = Buffer.from(input);
    bytes[offset] = value;
    assert.throws(() => inspectJpeg(bytes, { signal }), /PhotoMechanic/);
  }
});

test("Photo Mechanic retains work, memory and cancellation limits", () => {
  const baseline = new Resources({ signal });
  inspectJpeg(input, baseline);
  for (const [kind, limit] of [["work", "maxWork"], ["retained", "maxRetainedBytes"], ["decoded", "maxDecodedBytes"]] as const) {
    assert.throws(() => inspectJpeg(input, { signal, [limit]: baseline.usage[kind] - 1 }), ResourceLimitError);
  }
  const controller = new AbortController();
  const reason = new Error("cancel Photo Mechanic");
  const resources = new Resources({ signal: controller.signal });
  const admit = resources.admit.bind(resources);
  resources.admit = (kind, amount) => {
    if (resources.usage.work >= baseline.usage.work - 1) controller.abort(reason);
    admit(kind, amount);
  };
  assert.throws(() => inspectJpeg(input, resources), error => error === reason);
});

test("Photo Mechanic admits command output before publication", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/news.jpg", input);
    let stdout = "";
    await assert.rejects(async () => await createExiftoolCommand({ limits: { maxOutputBytes: 1 } }).execute({ command: "exiftool",
      args: ["-j", "-Rotation", "news.jpg"], fs, cwd: "/", env: {}, signal, stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } }, stderr: { async write() {} },
    }), /output.*exceeded/i);
    assert.equal(stdout, "");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/news.jpg")), input);
  } finally { await fs.destroy(); }
});
