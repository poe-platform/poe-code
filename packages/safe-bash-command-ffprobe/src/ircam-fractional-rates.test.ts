import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";
import cases from "./fixtures/ircam-fractional-rates.json" with { type: "json" };

// Recorded FFprobe 5.1.4 results with the FFmpeg 7.1 stream_groups schema.
for (const fixture of cases) {
  it(`rounds IRCAM fractional sample rates: ${fixture.name}`, async () => {
    const bytes = Buffer.alloc(fixture.inputBytes);
    bytes.set(Buffer.from(fixture.headerHex, "hex"));
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/in.sf", bytes);
    let output = "", diagnostic = "";
    const result = await createFfprobeCommand({ limits: fixture.limits }).execute({
      command: "ffprobe", ...createCommandArguments(fixture.args), cwd: "/", env: {}, fs, signal: new AbortController().signal,
      stdin: (async function* () {})(),
      stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
    });
    expect(result.exitCode, diagnostic).toBe(0);
    expect(diagnostic).toBe("");
    expect(JSON.parse(output)).toEqual(fixture.expected);
  });
}

it("rounds halfway rates to even through the synchronous API", () => {
  const fixture = cases.find(value => value.name === "8000.5/</False/clock")!;
  const bytes = Buffer.alloc(fixture.inputBytes);
  bytes.set(Buffer.from(fixture.headerHex, "hex"));
  expect(JSON.parse(evalSyncFfprobe(undefined, fixture.args, () => bytes)!)).toEqual(fixture.expected);
});
