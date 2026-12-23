import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, evalSyncExiftool } from "./command.js";
import { readJpegApp } from "./jpeg-app.js";
import { Resources, ResourceLimitError } from "./resources.js";
import fixture from "./fixtures/photoshop-lighting.json" with { type: "json" };

for (const item of fixture.cases) {
  test(`Photoshop lighting: ${item.name}`, async () => {
    const files = fixture.files[item.profile as keyof typeof fixture.files];
    const fs = createMemoryFuseFileSystem();
    try {
      for (const [name, hex] of Object.entries(files)) await writeFuseFile(fs, "/" + name, Buffer.from(hex, "hex"));
      let stdout = "", stderr = "";
      const result = await createExiftoolCommand().execute({
        command: "exiftool", args: item.args, fs, cwd: "/", env: {},
        signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      if (item.args.includes("-j")) assert.deepEqual(JSON.parse(stdout), JSON.parse(item.stdout));
      else assert.equal(stdout, item.stdout);
      for (const [name, hex] of Object.entries(files)) assert.equal(Buffer.from(await readFuseFile(fs, "/" + name)).toString("hex"), hex);
    } finally { await fs.destroy(); }
  });
}

test("synchronous Photoshop lighting selectors preserve inputs", () => {
  const input = Buffer.from(fixture.files.irb["input.jpg"], "hex"), original = Buffer.from(input);
  assert.equal(evalSyncExiftool(undefined, ["-s3", "-Photoshop:GlobalAngle", "-Photoshop:GlobalAltitude", "input.jpg"], () => input), "45\n30\n");
  assert.deepEqual(input, original);
});

test("lighting metadata skips JPEG pixels and honors the output budget", async () => {
  const input = Buffer.from(fixture.files.irb["input.jpg"], "hex");
  const sos = input.indexOf(Buffer.from([255, 218]));
  const end = sos + 2 + input.readUInt16BE(sos + 2);
  const image = Buffer.concat([input.subarray(0, end), Buffer.alloc(1024 * 1024), Buffer.from([255, 217])]);
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.jpg", image);
    const read = fs.read.bind(fs);
    fs.read = async (ino, fh, offset, size, options) => {
      assert.ok(Number(offset) + size <= end || Number(offset) >= image.length - 2, "must not read JPEG pixels");
      return read(ino, fh, offset, Math.min(size, 7), options);
    };
    for (const maxOutputBytes of [1024, 0]) {
      let stdout = "", stderr = "";
      const execution = createExiftoolCommand({ limits: { maxOutputBytes, maxRetainedBytes: 256 * 1024, maxWork: 256 * 1024 } }).execute({
        command: "exiftool", args: ["-j", "-GlobalAngle", "-GlobalAltitude", "input.jpg"], fs, cwd: "/", env: {},
        signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      if (maxOutputBytes) {
        assert.equal((await execution).exitCode, 0, stderr);
        assert.deepEqual(JSON.parse(stdout), [{ SourceFile: "input.jpg", GlobalAngle: 45, GlobalAltitude: 30 }]);
      } else {
        await assert.rejects(async () => await execution, /output bytes exceeded/);
        assert.equal(stdout, "");
      }
    }
    fs.read = read;
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/input.jpg")), image);
  } finally { await fs.destroy(); }
});

for (const id of [0x040d, 0x0419]) {
  test(`Photoshop lighting resource ${id} validates its own length`, () => {
    const payload = Buffer.from("50686f746f73686f7020332e30003842494d040d000000000004ffffffff", "hex");
    payload.writeUInt16BE(id, 18);
    const parts = [{ marker: 237, start: 0, payload }];
    const signal = new AbortController().signal;
    readJpegApp(parts, new Resources({ signal }), (name, value, group) => {
      assert.equal(name, id === 0x040d ? "GlobalAngle" : "GlobalAltitude");
      assert.equal(value, "4294967295");
      assert.equal(group, "Photoshop");
    });
    payload.writeUInt32BE(3, 22);
    assert.throws(() => readJpegApp(parts, new Resources({ signal }), () => assert.fail("truncated value must not be emitted")), /Truncated Photoshop global lighting/);
  });
}

for (const limits of [{ maxDecodedBytes: 0 }, { maxRetainedBytes: 0 }, { maxWork: 62 }]) {
  test(`Photoshop lighting admits resources before values: ${JSON.stringify(limits)}`, () => {
    const payload = Buffer.from("50686f746f73686f7020332e30003842494d040d000000000004ffffffff", "hex");
    const resources = new Resources({ signal: new AbortController().signal, ...limits });
    assert.throws(() => readJpegApp([{ marker: 237, start: 0, payload }], resources, () => assert.fail("unadmitted value must not be emitted")), ResourceLimitError);
  });
}
