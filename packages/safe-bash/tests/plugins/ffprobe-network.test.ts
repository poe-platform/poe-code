import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { ffprobeCommands } from "../../src/commands/ffprobe/index.js";
import { ffmpegCommands } from "../../src/commands/ffmpeg/index.js";
import { curlCommands } from "../../src/commands/curl/index.js";
import { fixture } from "../commands/helpers.js";

test("authorized curl downloads are readable by Wasm ffprobe through the virtual filesystem", async () => {
  const bytes = new Uint8Array(6), requests: string[] = [];
  let allowed = true;
  const fs = await fixture({});
  const shell = new Shell({ fs, cwd: "/work" }).use(curlCommands({
    authorize: () => allowed,
    transport: async request => {
      requests.push(request.url);
      return { status: 200, statusText: "OK", headers: [],
        body: (async function* () { yield bytes; })(), async dispose() {} };
    },
  })).use(ffprobeCommands());
  const args = "-f rawvideo -video_size 2x2 -show_entries stream=width,height -of json";
  try {
    const result = await shell.exec(`curl -fsS -o input.raw https://media.example/input.raw && ffprobe ${args} input.raw`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout).streams, [{ width: 2, height: 2 }]);
    assert.deepEqual(await readFuseFile(fs, "/work/input.raw"), bytes);
    allowed = false;
    const denied = await shell.exec("curl -fsS -o denied.raw https://media.example/input.raw");
    assert.notEqual(denied.exitCode, 0);
    assert.deepEqual(requests, ["https://media.example/input.raw"]);
  } finally { await shell.dispose(); }
});

test("the combined Wasm media plugin leaves direct URL fetching to curl", async () => {
  let fetched = false;
  const shell = new Shell({ fs: await fixture({}), capabilities: { fetch: async () => {
    fetched = true;
    return new Response(new Uint8Array(6));
  } } }).use(ffmpegCommands());
  try {
    const result = await shell.exec("ffprobe -f rawvideo -video_size 2x2 -show_entries stream=width -of json https://media.example/input.raw");
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes("Protocol not found"), result.stderr);
    assert.equal(fetched, false);
  } finally { await shell.dispose(); }
});
