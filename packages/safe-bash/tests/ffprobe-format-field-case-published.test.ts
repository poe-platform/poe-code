import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

// Recorded FFprobe 7.0.2 format fields; stdin filename from FFprobe 5.1.4.
const bytes = Buffer.concat([
  Buffer.from("524946462401000057415645666d74201000000001000100401f0000803e0000020010004c49535430000000494e464f494e414d05000000536f6e670000494152540500000042616e6400005874726107000000437573746f6d000064617461c8000000", "hex"),
  Buffer.alloc(200)
]);

test("bundled ffprobe matches format fields without changing key spelling or pipe omissions", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in.wav", bytes);
    for (const input of ["/in.wav", "pipe:0"]) for (const explicit of [false, true]) {
      for (const entries of [
        "format=format_name,nb_streams,size,filename,duration",
        "format=FORMAT_NAME,NB_STREAMS,SIZE,FILENAME,DURATION",
        "format=Format_Name,Nb_Streams,Size,Filename,Duration",
        "FORMAT=filename"
      ]) {
        let stdout = "", stderr = "";
        const result = await createFfprobeCommand({ limits: {
          maxInputBytes: bytes.length, maxOutputBytes: 8192, memoryBytes: 40 * 1024 * 1024
        } }).execute({
          command: "ffprobe", args: ["-v", "error", "-show_entries", entries, "-of", "json",
            ...(explicit ? ["-f", "wav"] : []), input],
          fs, cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: { async *[Symbol.asyncIterator]() {
            assert.equal(input, "pipe:0", "file input must not consume stdin");
            for (let offset = 0; offset < bytes.length; offset += 13) yield bytes.subarray(offset, offset + 13);
          } },
          stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
          stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
        });
        const route = `${entries}, ${input}, explicit=${explicit}`;
        if (entries.startsWith("FORMAT=")) {
          assert.equal(result.exitCode, 1, route);
          assert.ok(stderr.includes("No match for section 'FORMAT'"), `${route}: ${stderr}`);
        } else {
          assert.equal(result.exitCode, 0, `${route}: ${stderr}`);
          assert.equal(stderr, "", route);
          assert.deepEqual(JSON.parse(stdout), { format: {
            filename: input, nb_streams: 1, format_name: "wav",
            ...(input === "pipe:0" ? {} : { size: "300", duration: "0.012500" })
          } }, route);
        }
      }
    }
  } finally { await fs.destroy(); }
});
