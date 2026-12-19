import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { ffprobeCommands } from "../../src/commands/ffprobe/index.js";
import { fixture } from "../commands/helpers.js";

test("bundled ffprobe reports invalid media and missing files as structured errors", async () => {
  const fs = await fixture({ "invalid.bin": "not media" });
  const shell = new Shell({ fs, cwd: "/work" }).use(ffprobeCommands());
  try {
    const invalid = await shell.exec("ffprobe -v quiet -of json -show_error invalid.bin");
    assert.equal(invalid.exitCode, 1);
    assert.equal(invalid.stderr, "");
    assert.deepEqual(JSON.parse(invalid.stdout), {
      error: { code: -1094995529, string: "Invalid data found when processing input" },
    });
    const missing = await shell.exec("ffprobe -v quiet -of json -show_error missing.bin");
    assert.equal(missing.exitCode, 1);
    assert.equal(missing.stderr, "");
    assert.deepEqual(JSON.parse(missing.stdout), {
      error: { code: -44, string: "No such file or directory" },
    });
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/invalid.bin")), "not media");
  } finally { await shell.dispose(); }
});
