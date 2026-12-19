import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { ffprobeCommands } from "../../src/commands/ffprobe/index.js";
import { fixture } from "../commands/helpers.js";

test("bundled ffprobe rejects invalid interval clocks through the shell", async () => {
  const fs = await fixture({ "input.raw": new Uint8Array(6) });
  const shell = new Shell({ fs, cwd: "/work" }).use(ffprobeCommands());
  try {
    const invalid = await shell.exec("ffprobe -f rawvideo -video_size 2x2 -read_intervals '1:60%+1' -show_packets input.raw");
    assert.equal(invalid.exitCode, 1);
    assert.equal(invalid.stdout, "");
    assert.ok(invalid.stderr.includes("Invalid interval start specification"));
    const valid = await shell.exec("ffprobe -f rawvideo -video_size 2x2 -read_intervals '-1%+#1' -show_entries packet=pts -of json input.raw");
    assert.equal(valid.exitCode, 0, valid.stderr);
    assert.deepEqual(JSON.parse(valid.stdout), { packets: [{ pts: 0 }] });
  } finally { await shell.dispose(); }
});

test("bundled ffprobe truncates absolute and relative interval ends to microseconds", async () => {
  const fs = await fixture({ "input.raw": new Uint8Array(18 * 10) });
  const shell = new Shell({ fs, cwd: "/work" }).use(ffprobeCommands());
  try {
    for (const [interval, pts] of [["%0.4000009", [0, 1]], ["0.2%+0.2000009", [1]]] as const) {
      const result = await shell.exec(`ffprobe -v error -f rawvideo -video_size 3x2 -pixel_format rgb24 -framerate 5 -read_intervals '${interval}' -show_entries packet=pts -of json input.raw`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(JSON.parse(result.stdout), { packets: pts.map(pts => ({ pts })) });
    }
  } finally { await shell.dispose(); }
});
