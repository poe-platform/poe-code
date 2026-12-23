import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, type FfprobeLimits } from "./index.js";
import { formatTaggedRows, type TaggedAudioRow } from "./tag-format.js";
import fixtures from "./fixtures/compact-controls.json" with { type: "json" };

// Recorded FFprobe 7.0.2 output; FLAC padding removed, metadata and audio retained.
async function run(inputHex: string, writer: string, limits: Partial<FfprobeLimits> = {}) {
  const fs = createMemoryFuseFileSystem();
  try {
    const bytes = Buffer.from(inputHex, "hex");
    await writeFuseFile(fs, "/in.flac", bytes);
    let stdout = "", stderr = "";
    const result = await createFfprobeCommand({ limits: {
      maxInputBytes: bytes.length, maxMemoryBytes: 1048576, ...limits
    } }).execute({
      command: "ffprobe", ...createCommandArguments([
        "-v", "error", "-of", writer, "-show_entries", "format_tags=title", "/in.flac"
      ]), cwd: "/", env: {}, fs, signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    });
    return { exitCode: result.exitCode, stdout, stderr };
  } finally { await fs.destroy(); }
}

it.each(fixtures)("escapes $name like native compact C mode", async fixture => {
  expect(await run(fixture.inputHex, "compact", { maxOutputBytes: fixture.native.length }))
    .toEqual({ exitCode: 0, stdout: fixture.native, stderr: "" });
});

it.each(fixtures)("preserves literal $name with escaping disabled", async fixture => {
  expect(await run(fixture.inputHex, "compact=e=none"))
    .toEqual({ exitCode: 0, stdout: `format|tag:title=${fixture.value}\n`, stderr: "" });
});

it("honors explicit C escaping in the shared CSV writer", async () => {
  const fixture = fixtures[0]!;
  expect(await run(fixture.inputHex, "csv=e=c:nk=0"))
    .toEqual({ exitCode: 0, stdout: "format,tag:title=a\\bb\n", stderr: "" });
});

for (const limits of [{ maxOutputBytes: fixtures[0]!.native.length - 1 }, { maxMemoryBytes: 1 }]) {
  it(`keeps escaped tags bounded by ${Object.keys(limits)[0]}`, async () => {
    const result = await run(fixtures[0]!.inputHex, "compact", limits);
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain(Object.keys(limits)[0]);
  });
}

it("escapes split tag chunks incrementally without double escaping", async () => {
  let complete = false;
  async function* rows(): AsyncGenerator<TaggedAudioRow> {
    yield { section: "format", row: { tags: {} }, tags: {
      count: 1,
      async *entries() {
        yield { key: "title", async *text() {
          for (const chunk of ["a", "\b", "b\\b|", "one", "\f", "two\\f\n\r"]) yield chunk;
          complete = true;
        } };
      }
    } };
  }
  let output = "", incremental = false;
  for await (const chunk of formatTaggedRows(rows(), ["-of", "compact", "-show_entries", "format_tags=title", "/in.flac"])) {
    if (chunk.includes("\\b") && !complete) incremental = true;
    output += chunk;
  }
  expect(output).toBe("format|tag:title=a\\bb\\\\b\\|one\\ftwo\\\\f\\n\\r\n");
  expect(incremental).toBe(true);
});
