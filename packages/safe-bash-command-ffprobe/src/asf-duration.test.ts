import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand } from "./media.js";
import fixture from "./fixtures/asf-duration.json" with { type: "json" };

it("omits unknown ASF packet durations through the public command", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.asf", Buffer.from(fixture.input, "base64"));
  let stdout = "", stderr = "";
  const result = await createFfprobeCommand().execute({
    command: "ffprobe",
    ...createCommandArguments(["-v", "error", "-f", "asf", "-show_streams", "-show_packets", "-of", "json", "/input.asf"]),
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
    stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
  });
  expect(result.exitCode, stderr).toBe(0);
  expect(stderr).toBe("");
  const probe = JSON.parse(stdout);
  expect(probe.streams).toMatchObject(fixture.streams);
  expect(probe.packets.map((packet: Record<string, unknown>) =>
    Object.fromEntries(Object.entries(packet).filter(([key]) => ["pts", "dts", "size", "duration", "duration_time"].includes(key)))))
    .toEqual(fixture.packets);
});
