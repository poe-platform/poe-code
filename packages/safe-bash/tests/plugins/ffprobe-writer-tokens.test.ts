import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { ffprobeCommands } from "../../src/commands/ffprobe/index.js";
import { fixture } from "../commands/helpers.js";

test("bundled ffprobe decodes writer tokens after shell quoting", async () => {
  const fs = await fixture({
    "input.wav": Uint8Array.from(Buffer.from("524946464c00000057415645666d74201000000001000100401f0000803e0000020010004c49535410000000494e464f494e414d0400000061ff6200646174611000000000000000000000000000000000000000", "hex"))
  });
  const shell = new Shell({ fs, cwd: "/work" }).use(ffprobeCommands());
  try {
    const colon = await shell.exec('ffprobe -of "compact=s=\\:" -show_entries stream=index input.wav');
    assert.equal(colon.exitCode, 0, colon.stderr);
    assert.equal(colon.stdout, "stream:index=0\n");
    const pipe = await shell.exec(`ffprobe -of "csv=s='|'" -show_entries stream=index input.wav`);
    assert.equal(pipe.exitCode, 0, pipe.stderr);
    assert.equal(pipe.stdout, "stream|0\n");
    const replacement = await shell.exec(`ffprobe -of "json=svr='x:y'" -show_entries format_tags=title input.wav`);
    assert.equal(replacement.exitCode, 0, replacement.stderr);
    assert.equal(JSON.parse(replacement.stdout).format.tags.title, "ax:yb");
  } finally { await shell.dispose(); }
});
