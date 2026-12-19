import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { ffprobeCommands } from "../../src/commands/ffprobe/index.js";
import { fixture } from "../commands/helpers.js";

test("bundled ffprobe exposes structured discovery and media report switches", async () => {
  const bytes = new Uint8Array(6);
  const fs = await fixture({ "input.raw": bytes });
  const shell = new Shell({ fs, cwd: "/work" }).use(ffprobeCommands());
  try {
    const sections = await shell.exec("ffprobe -v error -sections");
    assert.equal(sections.exitCode, 0, sections.stderr);
    assert.equal(sections.stderr, "");
    assert.ok(sections.stdout.includes("FLAGS NAME/UNIQUE_NAME\n----\nW...   root\n"));
    assert.ok(sections.stdout.includes(".A..      streams\n....          stream\n"));
    assert.ok(sections.stdout.includes(".A..      packets\n....          packet\n"));
    const discovery = await shell.exec("ffprobe -show_versions -show_entries program_version=version -of json");
    assert.equal(discovery.exitCode, 0, discovery.stderr);
    assert.equal(discovery.stderr, "");
    const versions = JSON.parse(discovery.stdout);
    assert.deepEqual(versions.program_version, { version: "8.0.1" });
    assert.ok(versions.library_versions.some((library: { name: string }) => library.name === "libavcodec"));
    const media = await shell.exec("ffprobe -show_stream_groups -show_frames -show_log 48 -f rawvideo -video_size 2x2 -of json input.raw");
    assert.equal(media.exitCode, 0, media.stderr);
    assert.equal(media.stderr, "");
    const report = JSON.parse(media.stdout);
    assert.deepEqual(report.stream_groups, []);
    assert.ok(report.frames[0].logs.some((log: { message: string }) => log.message.includes("PACKET SIZE: 6")));
    assert.equal(report.frames[0].width, 2);
    assert.deepEqual(await readFuseFile(fs, "/work/input.raw"), bytes);
    const invalid = await shell.exec("ffprobe -show_log invalid input.raw");
    assert.equal(invalid.exitCode, 1);
    assert.equal(invalid.stdout, "");
    assert.ok(invalid.stderr.includes("Expected number for show_log"));
  } finally { await shell.dispose(); }
});
