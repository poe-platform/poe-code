import assert from "node:assert/strict";
import test from "node:test";
import { readFuseDirectory, readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { ffprobeCommands } from "../../src/commands/ffprobe/index.js";
import { ffmpegCommands } from "../../src/commands/ffmpeg/index.js";
import { fixture } from "../commands/helpers.js";

test("bundled ffprobe uses the shell network capability and honors its revocation", async () => {
  const bytes = new Uint8Array(6), requests: string[] = [];
  const fs = await fixture({ "input.raw": bytes });
  const shell = new Shell({ fs, cwd: "/work", capabilities: { fetch: async (url, options) => {
    requests.push(String(url));
    assert.equal(options?.redirect, "manual");
    return new Response(bytes);
  } } }).use(ffprobeCommands());
  const args = "-f rawvideo -video_size 2x2 -show_entries stream=width,height -of json";
  try {
    const remote = await shell.exec(`ffprobe ${args} https://media.example/input.raw`);
    assert.equal(remote.exitCode, 0, remote.stderr);
    assert.deepEqual(JSON.parse(remote.stdout).streams, [{ width: 2, height: 2 }]);
    const denied = await shell.exec(`ffprobe ${args} https://media.example/input.raw`, { capabilities: { fetch: undefined } });
    assert.equal(denied.exitCode, 1);
    assert.equal(denied.stdout, "");
    assert.ok(denied.stderr.includes("Network media loading is not configured"));
    const local = await shell.exec(`ffprobe ${args} input.raw`);
    assert.equal(local.exitCode, 0, local.stderr);
    assert.deepEqual(JSON.parse(local.stdout).streams, JSON.parse(remote.stdout).streams);
    assert.deepEqual(requests, ["https://media.example/input.raw"]);
    assert.deepEqual(await readFuseFile(fs, "/work/input.raw"), bytes);
    assert.equal((await readFuseDirectory(fs, "/work")).length, 1);
  } finally { await shell.dispose(); }
});

test("the bundled combined media plugin also uses authorized network input", async () => {
  const shell = new Shell({ fs: await fixture({}), capabilities: { fetch: async () => new Response(new Uint8Array(6)) } }).use(ffmpegCommands());
  try {
    const result = await shell.exec("ffprobe -f rawvideo -video_size 2x2 -show_entries stream=width -of json https://media.example/input.raw");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout).streams, [{ width: 2 }]);
  } finally { await shell.dispose(); }
});
