import { expect, it, onTestFinished } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe, formatFfprobeSourceChunks } from "./media.js";
import fixture from "./fixtures/optional-field-never.json" with { type: "json" };

// FFprobe 7.0.2 (libav.js 6.0.7.0.2), recorded without native tools in tests.
const bytes = Buffer.from(fixture.inputHex, "hex");
const expected = Buffer.from(fixture.referenceHex, "hex").toString();

for (const mode of ["never", "0"]) {
  const args = [...fixture.args];
  args[args.indexOf("-show_optional_fields") + 1] = mode;

  it(`omits available packet strings with ${mode} in asynchronous probing`, async () => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.wav", bytes);
    let stdout = "", stderr = "";
    const result = await createFfprobeCommand({ limits: fixture.limits }).execute({
      command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
      signal: new AbortController().signal,
      stdin: { [Symbol.asyncIterator]() { throw new Error("must read the mounted file"); } },
      stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    });
    expect(result.exitCode, stderr).toBe(0);
    expect(stderr).toBe("");
    expect(stdout).toBe(expected);
  });

  it(`omits available packet strings with ${mode} in synchronous probing`, () => {
    expect(evalSyncFfprobe(undefined, args, () => bytes)).toBe(expected);
  });
}

it("omits source-backed packet strings without reading their chunks", async () => {
  const hidden = { kind: "text" as const, chunks() { throw new Error("omitted text must not be read"); } };
  const packet = { codec_type: "audio" as const, stream_index: 0, pts: 0, duration: 512,
    size: "1024", pos: "44", flags: "K_", data: hidden };
  let output = "";
  for await (const chunk of formatFfprobeSourceChunks({
    streams: [], chapters: [],
    packets: [packet]
  }, {
    printFormat: "json", showOptionalFields: "never", showEntries: "packet=pts,duration,data",
    showPackets: true, showFrames: false, showStreams: false, showFormat: false,
    showChapters: false, showPrograms: false
  })) output += chunk;
  expect(output).toBe(expected);
});
