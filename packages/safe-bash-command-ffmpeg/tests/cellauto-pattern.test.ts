import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfmpegCommand } from "../src/index.js";
import recording from "./fixtures/cellauto-pattern.json" with { type: "json" };

for (const { case: fixture, expectedHex } of recording.fixtures) {
  it(`matches FFmpeg 7.0.2 ${fixture.name}`, async () => {
    const fs = createMemoryFuseFileSystem();
    for (const [path, hex] of Object.entries(fixture.files)) {
      await writeFuseFile(fs, path, Buffer.from(hex, "hex"));
    }
    let stderr = "";
    const result = await createFfmpegCommand({ limits: fixture.limits }).execute({
      command: "ffmpeg", ...createCommandArguments(fixture.args), cwd: "/", env: {}, fs,
      signal: new AbortController().signal, stdin: (async function* () {})(),
      stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    expect(result.exitCode, stderr).toBe(0);
    expect(Buffer.from(await readFuseFile(fs, "/out")).toString("hex")).toBe(expectedHex);
  });
}

for (const [name, limits] of [
  ["maxMemoryBytes", { maxMemoryBytes: 256 }],
  ["maxPixelsPerFrame", { maxPixelsPerFrame: 64 }],
  ["maxFrames", { maxFrames: 2 }],
  ["maxOutputBytes", { maxOutputBytes: 32 }]
] as const) {
  it(`retains ${name} for file-initialized cellauto`, async () => {
    const fixture = recording.fixtures[0]!.case;
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/pattern", Buffer.from("X  ++ X"));
    let stderr = "";
    const result = await createFfmpegCommand({ limits: { ...fixture.limits, ...limits } }).execute({
      command: "ffmpeg", ...createCommandArguments(fixture.args), cwd: "/", env: {}, fs,
      signal: new AbortController().signal, stdin: (async function* () {})(),
      stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    expect(result.exitCode).not.toBe(0);
    expect(stderr).toContain(name);
  });
}

it("honors cancellation while rendering a pattern", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/pattern", Buffer.from("X  ++ X"));
  const controller = new AbortController();
  const run = createFfmpegCommand().execute({
    command: "ffmpeg", ...createCommandArguments([
      "-f", "lavfi", "-i", "cellauto=size=1024x1024:filename=/pattern:start_full=0",
      "-frames:v", "4", "-f", "rawvideo", "/out"
    ]), cwd: "/", env: {}, fs, signal: controller.signal,
    stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} }
  });
  setTimeout(() => controller.abort(), 0);
  await expect(run).rejects.toMatchObject({ name: "AbortError" });
});
