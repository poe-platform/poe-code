import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash } from "node:crypto";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";
import fixtures from "./fixtures/ffprobe-image-packet-data.json" with { type: "json" };

// Recorded FFprobe WASM 5.1.4 output for JPEG, TIFF, PPM, PAM, QOI, TGA and EXR.
// Automatic detection and explicit image2 produced the same packet projections.
for (const { name, filename, inputHex, expected } of fixtures) {
  test(`bundled ffprobe preserves original ${name} packet bytes and hash`, async () => {
    const fs = createMemoryFuseFileSystem();
    const bytes = Buffer.from(inputHex, "hex");
    try {
      await writeFuseFile(fs, filename, bytes);
      const hex = expected.data.trimEnd().split("\n").slice(1)
        .map(line => line.slice(10, 49).replaceAll(" ", "")).join("");
      assert.equal(hex, inputHex);
      assert.equal(expected.data_hash, `SHA256:${createHash("sha256").update(bytes).digest("hex")}`);
      for (const format of [undefined, "image2"]) {
        for (const projection of ["data", "data_hash"] as const) {
          let stdout = "", stderr = "";
          const result = await createFfprobeCommand().execute({
            command: "ffprobe", args: ["-v", "error", ...(format ? ["-f", format] : []),
              ...(projection === "data" ? ["-show_data"] : ["-show_data_hash", "sha256"]),
              "-show_entries", `packet=${projection}`, "-of", "json", filename],
            fs, cwd: "/", env: {}, signal: new AbortController().signal,
            stdin: { async *[Symbol.asyncIterator]() {} },
            stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
            stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
          });
          assert.equal(result.exitCode, 0, `${format ?? "auto"}/${projection}: ${stderr}`);
          assert.equal(stderr, "");
          assert.deepEqual(JSON.parse(stdout), { packets: [{ [projection]: expected[projection] }] });
        }
      }
      let counts = "", diagnostic = "";
      const result = await createFfprobeCommand().execute({
        command: "ffprobe", args: ["-v", "error", "-f", "image2", "-count_packets", "-count_frames",
          "-show_entries", "packet=pos,size:frame=pkt_pos:stream=nb_read_packets,nb_read_frames",
          "-of", "json", filename],
        fs, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {} },
        stdout: { async write(chunk) { counts += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
      });
      assert.equal(result.exitCode, 0, diagnostic);
      const metadata = JSON.parse(counts);
      assert.deepEqual(metadata.streams, [{ nb_read_packets: "1", nb_read_frames: "1" }]);
      assert.equal(metadata.packets_and_frames.length, 2);
      const packet = metadata.packets_and_frames.find((row: { type: string }) => row.type === "packet");
      const frame = metadata.packets_and_frames.find((row: { type: string }) => row.type === "frame");
      assert.equal(packet.size, String(bytes.length));
      assert.equal(packet.pos, undefined);
      assert.equal(frame.pkt_pos, undefined);
    } finally { await fs.destroy(); }
  });
}

for (const projection of ["data", "data_hash"] as const) {
  for (const boundary of ["input", "output", "cancellation"] as const) {
    test(`image packet ${projection} preserves the caller's ${boundary} boundary`, async () => {
      const fs = createMemoryFuseFileSystem();
      const abort = new AbortController();
      const reason = new Error("stop image packet output");
      const { filename, inputHex } = fixtures[0]!;
      const bytes = Buffer.from(inputHex, "hex");
      let reserved = 0, outputBytes = 0, stderr = "";
      try {
        await writeFuseFile(fs, filename, bytes);
        const execution = createFfprobeCommand({ limits: {
          ...(boundary === "input" ? { maxInputBytes: bytes.length - 1 } : {}),
          ...(boundary === "output" ? { maxOutputBytes: 16 } : {})
        } }).execute({
          command: "ffprobe", args: ["-v", "error", "-f", "image2",
            ...(projection === "data" ? ["-show_data"] : ["-show_data_hash", "sha256"]),
            "-show_entries", `packet=${projection}`, "-of", "json", filename],
          fs, cwd: "/", env: {}, signal: abort.signal,
          stdin: { async *[Symbol.asyncIterator]() {} },
          memoryBudget: { reserve(size) {
            reserved += size;
            return () => { reserved -= size; };
          } },
          stdout: { async write(chunk) {
            outputBytes += chunk.byteLength;
            if (boundary === "cancellation") abort.abort(reason);
          } },
          stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
        });
        if (boundary === "cancellation") {
          await assert.rejects(Promise.resolve(execution), error => error === reason);
          assert.ok(outputBytes > 0);
        } else {
          assert.equal((await execution).exitCode, 1);
          assert.ok(stderr.includes(`Media ${boundary} limit exceeded`), stderr);
          assert.ok(outputBytes <= (boundary === "input" ? 0 : 16));
        }
        assert.equal(reserved, 0);
      } finally { await fs.destroy(); }
    });
  }
}
