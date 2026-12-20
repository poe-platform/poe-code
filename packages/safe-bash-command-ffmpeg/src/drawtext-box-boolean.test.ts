import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

async function render(box?: string) {
  const volume = Volume.fromJSON({ "/in": Buffer.alloc(64 * 32 * 3) });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    command: "ffmpeg",
    args: ["-v", "error", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", "64x32",
      "-i", "/in", "-vf", "drawtext=text=HI:fontsize=8:fontcolor=white:x=8:y=8:boxcolor=red" +
        (box === undefined ? "" : `:box=${box}`),
      "-frames:v", "1", "-pix_fmt", "rgb24", "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  assert.equal(result.exitCode, 0, stderr);
  const output = volume.readFileSync("/out") as Buffer;
  assert.equal(output.length, 64 * 32 * 3);
  return output;
}

it("renders the same red drawtext box for every true boolean alias", async () => {
  const enabled = await render("1");
  assert.ok(enabled.some((value, index) => index % 3 === 0 && value === 255 &&
    enabled[index + 1] === 0 && enabled[index + 2] === 0), "box must contain red pixels");
  for (const value of ["true", "yes", "on", "y", "enable", "enabled", "YES", "+1"]) {
    assert.ok((await render(value)).equals(enabled), `box=${value} must match box=1`);
  }
});

it("keeps the drawtext box disabled for omitted and false boolean aliases", async () => {
  const disabled = await render("0");
  assert.ok(disabled.some(value => value === 255), "text must remain visible");
  for (let offset = 0; offset < disabled.length; offset += 3) {
    assert.equal(disabled[offset], disabled[offset + 1], "disabled box must not add red pixels");
  }
  for (const value of [undefined, "", "false", "no", "off", "n", "disable", "disabled", "OFF", "-0"]) {
    assert.ok((await render(value)).equals(disabled), `box=${value} must match box=0`);
  }
});

it("rejects invalid drawtext box booleans", async () => {
  for (const value of ["maybe", "2", "-1", "0.5"]) {
    await assert.rejects(render(value), error =>
      error instanceof Error && error.message.includes("drawtext: box must be a boolean"));
  }
});
