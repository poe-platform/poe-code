import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { wavAst } from "@poe-code/mp4-ast";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand } from "./index.js";
import { evalSyncFfprobe, formatFfprobeSourceChunks } from "./media.js";
import fixture from "./fixtures/xml-spacing.json" with { type: "json" };

const bytes = Uint8Array.from(Buffer.from(fixture.inputHex, "hex"));

for (const inputOptions of [[], ["-f", "wav"]]) {
  it.each(fixture.cases)(`separates XML sections for $name (${inputOptions.length ? "explicit WAV" : "auto"})`, async ({ entries, stdout: expected }) => {
    const args = ["-v", "error", "-show_entries", entries, "-of", "xml", ...inputOptions, "/in.wav"];
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/in.wav", bytes);
    let stdout = "", stderr = "";
    const result = await createFfprobeCommand({ limits: fixture.limits }).execute({
      command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
      signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    });
    expect(result.exitCode, stderr).toBe(0);
    expect(stderr).toBe("");
    expect(stdout).toBe(expected);
    expect(evalSyncFfprobe(undefined, args, () => bytes)).toBe(expected);
  });
}

it("separates top-level sections without separating streamed records", async () => {
  let reads = 0, retired = false;
  const stream = wavAst().probe(bytes).streams[0]!;
  async function* streams() {
    try {
      for (let index = 0; index < 2; index++) {
        reads++;
        yield { ...stream, index };
      }
    } finally { retired = true; }
  }
  const chunks = formatFfprobeSourceChunks({ streams: streams(), chapters: [] }, {
    printFormat: "xml", showEntries: "stream=index", showStreams: true,
    showFormat: false, showPackets: false, showFrames: false, showPrograms: true,
    showStreamGroups: true, showChapters: true
  });
  let output = "";
  for await (const chunk of chunks) {
    output += chunk;
    if (output.endsWith('        <stream index="0"/>\n')) expect(reads).toBe(1);
  }
  expect(reads).toBe(2);
  expect(retired).toBe(true);
  expect(output).toBe(`<?xml version="1.0" encoding="UTF-8"?>
<ffprobe>
    <programs>
    </programs>

    <stream_groups>
    </stream_groups>

    <streams>
        <stream index="0"/>
        <stream index="1"/>
    </streams>

    <chapters>
    </chapters>
</ffprobe>
`);
});

it("does not add blank lines around a single top-level section", () => {
  expect(evalSyncFfprobe(undefined, ["-v", "error", "-show_entries", "format=duration", "-of", "xml", "/in.wav"], () => bytes))
    .toBe(`<?xml version="1.0" encoding="UTF-8"?>
<ffprobe>
    <format duration="0.012500"/>
</ffprobe>
`);
});
