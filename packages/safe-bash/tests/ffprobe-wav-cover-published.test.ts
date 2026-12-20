import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { it } from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

it("lists the JPEG artwork frame in a WAV file through the bundled FFprobe", async () => {
  const bytes = readFileSync(new URL("./fixtures/wav-jpeg-cover.wav", import.meta.url));
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in.wav", bytes);
    let output = "", diagnostic = "";
    const result = await createFfprobeCommand().execute({
      command: "ffprobe", ...createCommandArguments(["-v", "error", "-select_streams", "v",
        "-show_entries", "frame=stream_index,width,height", "-of", "json", "/in.wav"]),
      cwd: "/", env: {}, fs, signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
    });
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(JSON.parse(output), { frames: [{ stream_index: 1, width: 16, height: 8 }] });
  } finally { await fs.destroy(); }
});
