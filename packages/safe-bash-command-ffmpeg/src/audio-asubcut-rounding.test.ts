import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { executeWithVolume } from "./test-filesystem.test.js";
import { createFfmpegCommand } from "./index.js";

// First 32 stereo PCM16 frames of recorded @ffmpeg/core 0.12.10 controls at 96 kHz.
const inputHex = "6810204e1d39f347695aa4563a6e213af57041571b62132d5e44f44d2a1dbc229ff3f03a4dcf2a1bd2b6ae209faead1433b85b03ced1a60cc5f6b4e75b20ac00fd46c3d1a063a0ef0c71ccc3cd6c56daa857dfbd723598c3660c11befae378af86c357c1f2b027a29dafb4c4c2bfba9e6dde54c6070636a6562f2dc6d1523eb7";
const expected = {
  4: "6110fe4df6388f47015afb557b6d3939d46f1a569e60b22b99425e4c3b1bf620aaf1013974cd17192fb5811e40ad6a1218b70e01e7d0530af7f568e5831f6bfef84597cf516290ed606fdfc1c16a94d847554cbcd4323dc2ad09edbc49e195aefdc0b3c0a7aec8a199ad98c4febde39ed5dcc0c67b04e3a6b42d1ac7f75064b8",
  5: "5f10f64dec387747e959d3554d6d0239906fd45544605f2b2e42fe4bc61a8a2034f18d3804cd9918ccb4fe1deeace211d6b68400b2d0c809c7f5dee4511fe4fdbc4516cf036216edfd6e6dc1476a2dd8b954efbb3832eec10a09acbca8e063ae66c091c01faeb6a122ad96c497bdf19e78dcdfc6220410a7552d57c78b50aeb8",
  6: "5d10ed4de3386047d059aa551f6dca384b6f8d55e95f0b2bc2419e4b511a1e20bdf0173894cc1c186ab47b1d9cac591195b6faff7dd03d0999f555e4201f5efd804595ceb6619cec9a6efcc0cd69c7d72b5495bb9c31a1c168086dbc09e034aed0bf70c099ada6a1adac96c432bd029f1edc00c7cb0341a7f92c96c72150fbb8",
  7: "5c10e54dd9384847b7598255f16c9338066f47558e5fb72a56413d4bdb19b21f46f0a23724cc9e1707b4f81c4bacd11054b670ff49d0b2086bf5cce3f01ed8fc464515ce6a6123ec376e8cc0546962d79e533bbb013155c1c6072fbc6adf05ae3cbf51c014ad98a13aac98c4cebc149fc5db22c7750373a79e2cd8c7ba4f4ab9",
} as const;

for (const [option, order] of [
  ["order=4", 4], ["order=5", 5], ["order=6", 6], ["order=7", 7],
  ["order=4.5", 4], ["order=6.5", 6], ["order=3.5", 4], ["order=5.5", 6],
  ["order=4.49", 4], ["order=4.51", 5], ["20:6.5:1", 6]
] as const) it(`asubcut=${option} matches recorded order ${order}`, async () => {
  const { volume, result, stderr } = await run(option);
  assert.equal(result.exitCode, 0, stderr);
  assert.equal((volume.readFileSync("/out") as Buffer).toString("hex"), expected[order]);
});

it("rounds half-integer orders in filter graphs", async () => {
  const { volume, result, stderr } = await run("order=4.5", true);
  assert.equal(result.exitCode, 0, stderr);
  assert.equal((volume.readFileSync("/out") as Buffer).toString("hex"), expected[4]);
});

for (const option of ["order=2.9", "order=20.1", "order=NaN", "order=Infinity", "order=", "order=2.9:order=4"]) {
  it(`rejects ${option} before rounding and preserves the destination`, async () => {
    const { volume, result, stderr } = await run(option);
    assert.equal(result.exitCode, 1);
    assert.match(stderr, /asubcut: invalid order/);
    assert.equal(volume.readFileSync("/out", "utf8"), "KEEP");
  });
}

async function run(option: string, graph = false) {
  const volume = Volume.fromJSON({ "/out": "KEEP" });
  volume.writeFileSync("/in", Buffer.from(inputHex, "hex"));
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    args: ["-v", "error", "-y", "-f", "s16le", "-ar", "96000", "-ac", "2", "-i", "/in",
      ...(graph ? ["-filter_complex", `[0:a]asubcut=${option}[out]`, "-map", "[out]"] : ["-af", `asubcut=${option}`]),
      "-f", "s16le", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  } as never, volume);
  return { volume, result, stderr };
}
