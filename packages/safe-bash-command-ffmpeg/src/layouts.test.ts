import assert from "node:assert/strict";
import { it, mock } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";
import { parseAudioChannelLayout, audioSpeakerMasks } from "./audio-channel-layout.js";

async function run(args: string[], maxOutputBytes?: number) {
  const fs = createMemoryFuseFileSystem();
  const input = mock.fn(() => { throw new Error("Discovery must not read input"); });
  const open = mock.method(fs, "open", input);
  let stdout = "", stderr = "";
  try {
    const result = await createFfmpegCommand({ limits: maxOutputBytes === undefined ? {} : { maxOutputBytes } }).execute({
      command: "ffmpeg", ...createCommandArguments(args), cwd: "/", env: {}, fs,
      signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() { yield input(); } },
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(input.mock.callCount(), 0);
    return { ...result, stdout, stderr };
  } finally { open.mock.restore(); await fs.destroy(); }
}

for (const prefix of [[], ["-hide_banner"]]) {
  it(`lists channel layouts without media (${prefix.join(" ")})`, async () => {
    const args = [...prefix, "-layouts"];
    const result = await run(args);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.ok(result.stdout.startsWith("Individual channels:\nNAME           DESCRIPTION\n"));
    assert.ok(result.stdout.includes("\nmono           FC\nstereo         FL+FR\n"));
    assert.equal(evalSyncFfmpeg(args), result.stdout);
    const [channels, layouts] = result.stdout.split("\nStandard channel layouts:\nNAME           DECOMPOSITION\n");
    for (const row of channels!.trimEnd().split("\n").slice(2)) {
      const name = row.split(" ", 1)[0]!;
      assert.ok(audioSpeakerMasks[name], name);
    }
    for (const row of layouts!.trimEnd().split("\n")) {
      const [name, decomposition] = row.split(" ").filter(Boolean);
      assert.equal(parseAudioChannelLayout(name!).join("+"), decomposition, name);
    }
  });
}

it("accounts for layout output before publishing", async () => {
  const report = await run(["-layouts"]);
  const bytes = new TextEncoder().encode(report.stdout).length;
  assert.ok(bytes > 0 && bytes < 8192);
  assert.deepEqual(await run(["-layouts"], bytes), report);
  const limited = await run(["-layouts"], bytes - 1);
  assert.notEqual(limited.exitCode, 0);
  assert.equal(limited.stdout, "");
  assert.ok(limited.stderr.includes("Resource limit exceeded for maxOutputBytes"));
});

it("preserves format discovery and unknown-option rejection", async () => {
  const formats = await run(["-formats"]);
  assert.equal(formats.exitCode, 0);
  assert.equal(formats.stderr, "");
  assert.ok(formats.stdout.startsWith("File formats:\n"));
  assert.deepEqual(await run(["-unknown_layouts"]), { exitCode: 8, stdout: "", stderr: "ffmpeg: Unrecognized option 'unknown_layouts'\n" });
});
