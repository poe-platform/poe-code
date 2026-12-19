import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { parseMkv, type MediaResourceLimits } from "@poe-code/mp4-ast";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";
import fixture from "../../mp4-ast/src/fixtures/mkv-cover-packet.json" with { type: "json" };

async function probe(hex: string, args: string[], limits: MediaResourceLimits = {}, signal = new AbortController().signal) {
  const bytes = Buffer.from(hex, "hex");
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/in.mkv", bytes);
  let output = "", diagnostic = "";
  const result = await createFfprobeCommand({ limits: { ...fixture.limits, maxInputBytes: bytes.length, ...limits } }).execute({
    command: "ffprobe", ...createCommandArguments(["-v", "error", ...args, "-of", "json", "/in.mkv"]),
    cwd: "/", env: {}, fs, signal,
    stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
    stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
  });
  return { ...result, output, diagnostic };
}

// Recorded FFprobe output: FileData is one unchanged PNG packet, before cluster packets.
for (const [hex, index] of [[fixture.coverHex, 3], [fixture.mixedHex, 5]] as const) {
  it(`exposes one PNG cover packet at stream ${index}`, async () => {
    const result = await probe(hex, ["-select_streams", String(index), "-show_data_hash", "sha256", "-count_packets",
      "-show_entries", "packet=stream_index,size,data_hash:stream=index,nb_read_packets"]);
    expect(result.exitCode, result.diagnostic).toBe(0);
    const attachment = parseMkv(Buffer.from(hex, "hex")).attachments.at(-1)!;
    const hash = "SHA256:" + createHash("sha256").update(attachment.data).digest("hex");
    expect(hash).toBe("SHA256:78253200c249d4d84293b2a1e6fc803adedeba8645f38d6bc2f6734a2dfacec9");
    expect(JSON.parse(result.output)).toEqual({
      packets: [{ stream_index: index, size: "72", data_hash: hash }],
      streams: [{ index, nb_read_packets: "1" }], programs: [], stream_groups: []
    });
  });
}

it("counts the cover without requesting packet output in asynchronous and synchronous probing", async () => {
  const args = ["-select_streams", "3", "-count_packets", "-show_entries", "stream=index,nb_read_packets"];
  const result = await probe(fixture.coverHex, args);
  expect(result.exitCode, result.diagnostic).toBe(0);
  const expected = { programs: [], stream_groups: [], streams: [{ index: 3, nb_read_packets: "1" }] };
  expect(JSON.parse(result.output)).toEqual(expected);
  const output = evalSyncFfprobe(Buffer.from(fixture.coverHex, "hex"), [...args, "-of", "json", "-"]);
  expect(JSON.parse(output!)).toEqual(expected);
});

it("retains stream order and tags while emitting covers before cluster packets", async () => {
  const result = await probe(fixture.mixedHex, ["-show_entries", "packet=stream_index,size:stream=index,codec_type:stream_tags=filename,title,mimetype"]);
  expect(result.exitCode, result.diagnostic).toBe(0);
  const output = JSON.parse(result.output);
  expect(output.packets).toEqual([{ stream_index: 5, size: "72" }, { stream_index: 0, size: "32" }]);
  expect(output.streams.slice(3)).toEqual([
    { index: 3, codec_type: "attachment", tags: { filename: "guide.txt", title: "Sample 1", mimetype: "text/plain" } },
    { index: 4, codec_type: "attachment", tags: { filename: "notes.txt", title: "Sample 2", mimetype: "text/plain" } },
    { index: 5, codec_type: "video", tags: { filename: "cover.png", title: "Sample 3", mimetype: "image/png" } }
  ]);
});

it("leaves text attachments without packets", async () => {
  const result = await probe(fixture.mixedHex, ["-select_streams", "t", "-count_packets", "-show_entries", "packet=stream_index,size:stream=index,nb_read_packets"]);
  expect(result.exitCode, result.diagnostic).toBe(0);
  expect(JSON.parse(result.output)).toEqual({ packets: [], streams: [{ index: 3 }, { index: 4 }], programs: [], stream_groups: [] });
});

for (const [limit, value] of Object.entries({ maxInputBytes: 1, maxOutputBytes: 32, maxMemoryBytes: 1, maxStreams: 3 })) {
  it(`enforces ${limit} for cover packets`, async () => {
    const result = await probe(fixture.coverHex, ["-show_packets"], { [limit]: value });
    expect(result.exitCode).not.toBe(0);
    expect(result.diagnostic).toContain(limit);
  });
}

it("preserves cancellation for cover packets", async () => {
  await expect(probe(fixture.coverHex, ["-show_packets"], {}, AbortSignal.abort(new Error("cover cancelled")))).rejects.toThrow("cover cancelled");
});
