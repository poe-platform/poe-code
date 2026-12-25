import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

// Recorded FFprobe 6.1.1-3ubuntu5 packet positions, sizes and SHA-256 payloads.
const fixtures = new URL("./fixtures/asf/", import.meta.url);
const references = JSON.parse(readFileSync(new URL("asf-packet-positions.json", fixtures), "utf8")) as Record<string,
  { stream_index: number; pts: number; pos: string; size: string; data_hash: string }[]>;
for (const [name, packets] of Object.entries(references)) {
  it(`reports ASF packet starts without changing payload hashes for ${name}`, async () => {
    const bytes = readFileSync(new URL(name, fixtures));
    const args = ["-v", "error", "-f", "asf", "-show_packets", "-show_data_hash", "sha256",
      "-show_entries", "packet=stream_index,pts,pos,size,data_hash", "-of", "json", "/in.asf"];
    const fs = createMemoryFuseFileSystem();
    let output = "", error = "";
    try {
      await writeFuseFile(fs, "/in.asf", bytes);
      const result = await createFfprobeCommand().execute({
        command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
        signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {} },
        stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { error += new TextDecoder().decode(chunk); } }
      });
      expect(result.exitCode, error).toBe(0);
      expect(error).toBe("");
      // The AST groups records by stream; compare each stream's native order.
      for (const streamIndex of new Set(packets.map(packet => packet.stream_index))) {
        expect(JSON.parse(output).packets.filter((packet: { stream_index: number }) => packet.stream_index === streamIndex))
          .toEqual(packets.filter(packet => packet.stream_index === streamIndex));
      }
      expect(JSON.parse(evalSyncFfprobe(undefined, args, () => bytes)!)).toEqual(JSON.parse(output));
    } finally { await fs.destroy(); }
  });
}
