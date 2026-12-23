import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import cases from "./fixtures/jpeg-spiff-profile.json" with { type: "json" };
import { createExiftoolCommand, evalSyncExiftool } from "./command.js";
import { readJpegApp } from "./jpeg-app.js";
import { Resources, ResourceLimitError } from "./resources.js";

const signal = new AbortController().signal;

// Exact inputs and compact results recorded with ExifTool 13.59.
for (const recorded of cases) {
  test(recorded.name, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      for (const [name, hex] of Object.entries(recorded.files)) await writeFuseFile(fs, "/" + name, Buffer.from(hex, "hex"));
      let stdout = "", stderr = "";
      const result = await createExiftoolCommand().execute({ command: "exiftool", args: recorded.args,
        fs, cwd: "/", env: {}, signal, stdin: (async function* () {})(),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, recorded.exitCode);
      assert.equal(stderr, recorded.stderr);
      if (recorded.args.includes("-j")) assert.deepEqual(JSON.parse(stdout), JSON.parse(recorded.stdout));
      else assert.equal(stdout, recorded.stdout);
      for (const [name, hex] of Object.entries(recorded.files)) assert.equal(Buffer.from(await readFuseFile(fs, "/" + name)).toString("hex"), hex);
    } finally { await fs.destroy(); }
  });
}

test("SPIFF profile labels, unknown values and raw versions use the existing converters", () => {
  const input = Buffer.from(cases[0]!.files["input.jpg"], "hex");
  const labels = ["Not Specified", "Continuous-tone Base", "Continuous-tone Progressive", "Bi-level Facsimile", "Continuous-tone Facsimile"];
  for (const profile of [0, 1, 2, 3, 4, 255]) {
    input[14] = profile;
    assert.equal(evalSyncExiftool(input, ["-s3", "-SPIFF:ProfileID", "-"]), (labels[profile] ?? "Unknown (255)") + "\n");
    assert.equal(evalSyncExiftool(input, ["-s3", "-SPIFF:ProfileID#", "-"]), profile + "\n");
  }
  assert.equal(evalSyncExiftool(input, ["-s3", "-n", "-SPIFFVersion", "-"]), "1 2\n");
  input[12] = 12; input[13] = 34;
  assert.equal(evalSyncExiftool(input, ["-s3", "-SPIFFVersion", "-"]), "12.34\n");
});

test("SPIFF fields require the APP8 signature and complete field bytes", () => {
  const payload = Buffer.from("5350494646000102010300000000000800000008030805010000004800000090", "hex");
  for (const [marker, bytes, expected] of [
    [232, payload, ["SPIFFVersion", "ProfileID"]],
    // The specification's unpadded header has the same version/profile offsets.
    [232, Buffer.concat([payload.subarray(0, 10), payload.subarray(12)]), ["SPIFFVersion", "ProfileID"]],
    [231, payload, []], [232, Buffer.from("NOTSPIFF"), []],
    [232, payload.subarray(0, 7), []], [232, payload.subarray(0, 8), ["SPIFFVersion"]],
    [232, payload.subarray(0, 9), ["SPIFFVersion", "ProfileID"]],
  ] as const) {
    const names: string[] = [];
    readJpegApp([{ marker, start: 2, payload: bytes }], new Resources({ signal }), name => names.push(name));
    assert.deepEqual(names, expected);
  }
});

for (const limit of ["maxWork", "maxRetainedBytes", "maxDecodedBytes"] as const) {
  test(`SPIFF admits ${limit} before delivering metadata`, () => {
    const payload = Buffer.from("535049464600010201", "hex");
    let count = 0;
    assert.throws(() => readJpegApp([{ marker: 232, start: 2, payload }], new Resources({ signal, [limit]: limit === "maxWork" ? payload.length : 0 }), () => count++), ResourceLimitError);
    assert.equal(count, 0);
  });
}

test("SPIFF metadata skips scan data and admits output before writing", async t => {
  const fs = createMemoryFuseFileSystem();
  try {
    const original = Buffer.from(cases[0]!.files["input.jpg"], "hex");
    const scanStart = original.indexOf(Buffer.from("ffda", "hex"));
    const scanEnd = scanStart + 2 + original.readUInt16BE(scanStart + 2);
    const input = Buffer.concat([original.subarray(0, scanEnd), Buffer.alloc(1024 * 1024, 1), Buffer.from([255, 217])]);
    await writeFuseFile(fs, "/input.jpg", input);
    const read = t.mock.method(fs, "read");
    for (const maxOutputBytes of [4096, 1]) {
      let stdout = "";
      const invocation = createExiftoolCommand({ limits: { maxOutputBytes } }).execute({ command: "exiftool",
        args: ["-j", "-SPIFFVersion", "/input.jpg"], fs, cwd: "/", env: {}, signal, stdin: (async function* () {})(),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write() {} },
      });
      if (maxOutputBytes === 1) {
        await assert.rejects(async () => await invocation, /output.*exceeded/i);
        assert.equal(stdout, "");
      } else {
        assert.equal((await invocation).exitCode, 0);
        assert.deepEqual(JSON.parse(stdout), [{ SourceFile: "/input.jpg", SPIFFVersion: 1.2 }]);
      }
    }
    assert.ok(read.mock.calls.length > 0);
    for (const call of read.mock.calls) {
      const offset = Number(call.arguments[2]), size = call.arguments[3];
      assert.ok(offset + size <= scanEnd || offset >= input.length - 2, `unexpected scan read at ${offset} (${size} bytes)`);
    }
  } finally { await fs.destroy(); }
});
