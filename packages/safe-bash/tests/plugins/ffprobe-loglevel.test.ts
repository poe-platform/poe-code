import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { ffprobeCommands } from "../../src/commands/ffprobe/index.js";
import { fixture } from "../commands/helpers.js";

test("bundled ffprobe filters diagnostics without hiding reports or codec capabilities", async () => {
  const fs = await fixture({});
  const shell = new Shell({ fs, cwd: "/work" }).use(ffprobeCommands());
  try {
    const quiet = await shell.exec("ffprobe -v fatal -show_error -of json absent.wav");
    assert.equal(quiet.exitCode, 1);
    assert.equal(quiet.stderr, "");
    assert.deepEqual(JSON.parse(quiet.stdout), { error: { code: -2, string: "No such file or directory" } });
    const error = await shell.exec("ffprobe -v quiet -loglevel level+error -show_error -of json absent.wav");
    assert.equal(error.exitCode, 1);
    assert.ok(error.stderr.includes("[error]"));
    assert.equal(error.stdout, quiet.stdout);
    const codecs = await shell.exec("ffprobe -v quiet -codecs");
    assert.equal(codecs.exitCode, 0, codecs.stderr);
    assert.ok(codecs.stdout.includes(" D.V..S apng "));
    assert.ok(codecs.stdout.includes(" ..V... hevc "));
    const encoders = await shell.exec("ffprobe -encoders");
    assert.equal(encoders.exitCode, 0, encoders.stderr);
    assert.ok(encoders.stdout.includes(" V..... libx264 "));
    assert.ok(!encoders.stdout.includes(" apng "));
  } finally { await shell.dispose(); }
});
