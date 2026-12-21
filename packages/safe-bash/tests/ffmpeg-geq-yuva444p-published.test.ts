import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Two-frame FFmpeg 7.0.2 recording exercises every YUVA plane and bilinear edges.
const fixture = {
  "name": "geq/yuva444p/4/bilinear/0",
  "args": [
    "-v",
    "error",
    "-f",
    "rawvideo",
    "-pixel_format",
    "yuva444p",
    "-video_size",
    "4x6",
    "-framerate",
    "4",
    "-i",
    "/in",
    "-vf",
    "geq=lum_expr=0+p(X\\,Y)/2:cb_expr=40+p(X\\,Y)/2:cr_expr=80+p(X\\,Y)/2:alpha_expr=120+p(X\\,Y)/2:interpolation=bilinear",
    "-pix_fmt",
    "yuva444p",
    "-bitexact",
    "-f",
    "rawvideo",
    "/out"
  ],
  "input": "0b30557a9fc5ea0f34597fa4c9ee13395e83a8cdf3183d6287add2f71c41678cb1d6fb21466b90b5db00254a6f95badf04294f7499bee3092e53789dc3e80d32577da2c7ec11375c81a6cbf1163b6085abd0f51a3f658aafd4f91f44698eb3d9fe23486d93b8dd02274d7297bce1072c51769bc1e60b30557ba0c5ea0f355a7fa4c9ef14395e83a9cef3183d6388add2f71d42678cb1d7fc21466b91b6db00254b7095badf052a4f7499bfe4092e53799ec3e80d33587da2c7ed12375c81a7cc",
  "expected": "05182a2a4f6275751a2c3f3f647709092f4154542f4154546b7e919136485b5b8093a5a54b5d707095283a3a95283a3a526477779cafc1c167798c8cb1c456567b8ea1a17b8ea1a1b8cbdddd8395a8a8cde0f2f297aabdbde2f48787e2f487877f112424495c6e6e132639395e700303283b4d4d283b4d4d65788a8a2f4255557a8c9f9f445769698fa134348fa13434cb5e717196a8bbbb60738585abbd505075889a9a75889a9ab2c4d7d77c8fa1a1c7d9ecec91a4b6b6dbee8181dbee8181"
};

test("bundled geq evaluates YUVA planes with FFmpeg 7 bilinear edges", async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = Buffer.from(fixture.input, "hex");
    const expected = Buffer.from(fixture.expected, "hex");
    await writeFuseFile(fs, "/in", input);
    let stderr = "";
    let reserved = 0;
    let checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: fixture.args, fs, cwd: "/", env: {},
      signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
      stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.equal(output.length, expected.length);
    assert.equal(output.findIndex((value, index) => value !== expected[index]), -1, "first differing recorded byte");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.ok(checks > 1);
    assert.equal(reserved, 0);
  });
