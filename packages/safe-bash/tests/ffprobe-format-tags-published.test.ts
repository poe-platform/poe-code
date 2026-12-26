import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";
import cases from "./fixtures/ffprobe-format-tags.json" with { type: "json" };

// Recorded FFprobe 7.0.2 WAV INFO/ID3 inputs and format=tags output.
// Scalar field names must not implicitly select nested tag sections.
for (const { name, inputHex, expected, tags } of cases) {
  test(`bundled ffprobe separates format fields from ${name} tags`, async () => {
    const bytes = Buffer.from(inputHex, "hex");
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in.wav", bytes);
      const selections = [
        ["format=tags", expected],
        ["format=tags,title", expected],
        ["format_tags", { format: { tags } }],
        ["format_tags=title", { format: { tags: { title: tags.title } } }],
        ["format=tags:format_tags", { format: { tags } }],
        ["format=tags:format_tags=title", { format: { tags: { title: tags.title } } }],
        ["format=TAGS:format_tags=TITLE", { format: { tags: { title: tags.title } } }]
      ] as const;
      for (const [entries, output] of selections) {
        for (const [input, format] of [["/in.wav", []], ["/in.wav", ["-f", "wav"]], ["pipe:0", []]] as const) {
          let stdout = "", stderr = "";
          const result = await createFfprobeCommand({ limits: {
            maxInputBytes: bytes.length, maxOutputBytes: 8192, memoryBytes: 40 * 1024 * 1024
          } }).execute({
            command: "ffprobe", args: ["-v", "error", "-show_entries", entries, "-of", "json", ...format, input],
            fs, cwd: "/", env: {}, signal: new AbortController().signal,
            stdin: { async *[Symbol.asyncIterator]() {
              assert.equal(input, "pipe:0", "file input must not consume stdin");
              for (let offset = 0; offset < bytes.length; offset += 13) yield bytes.subarray(offset, offset + 13);
            } },
            stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
            stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
          });
          const route = `${entries}: ${input} ${format.join(" ")}`;
          assert.equal(result.exitCode, 0, `${route}: ${stderr}`);
          assert.equal(stderr, "", route);
          assert.deepEqual(JSON.parse(stdout), output, route);
        }
      }
    } finally { await fs.destroy(); }
  });
}

test("bundled ffprobe keeps section names case sensitive", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    let stderr = "";
    const result = await createFfprobeCommand().execute({
      command: "ffprobe", args: ["-v", "error", "-show_entries", "FORMAT_tags=title", "-of", "json", "pipe:0"],
      fs, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: { [Symbol.asyncIterator]() { assert.fail("invalid sections must not consume stdin"); } },
      stdout: { async write() { assert.fail("invalid sections must not produce output"); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    });
    assert.equal(result.exitCode, 1);
    assert.ok(stderr.includes("No match for section 'FORMAT_tags'"), stderr);
  } finally { await fs.destroy(); }
});
