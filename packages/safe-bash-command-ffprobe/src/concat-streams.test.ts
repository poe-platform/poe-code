import { afterEach, expect, it, vi } from "vitest";
import { encodeWav } from "@poe-code/audio-ast";
import { createMediaAstRegistry, MediaBudgetTracker, wavAst } from "@poe-code/mp4-ast";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand } from "./media.js";
import { probeConcat } from "./concat.js";
import reference from "./fixtures/concat-packets.json" with { type: "json" };

afterEach(() => vi.restoreAllMocks());

const wav = encodeWav({ sampleRate: 8000, channels: [new Float64Array(8000)] });

it.each([false, true])("keeps declared stream tags separate from packet tags (explicit concat: %s)", async explicit => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/a.wav", wav);
  await writeFuseFile(fs, "/b.wav", wav);
  await writeFuseFile(fs, "/list.ffconcat", new TextEncoder().encode(
    "ffconcat version 1.0\nstream\nexact_stream_id 0\nstream_meta title Music\nfile a.wav\nduration 1\nfile_packet_meta camera left\nfile b.wav\nduration 1\n"
  ));
  let output = "", diagnostic = "";
  const result = await createFfprobeCommand().execute({
    command: "ffprobe", ...createCommandArguments([
      "-v", "error", ...(explicit ? ["-f", "concat"] : []), "-show_packets", "-show_entries",
      "packet=pts,duration,size:packet_tags:stream_tags=title", "-of", "json", "/list.ffconcat"
    ]), cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
    stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
  });
  expect(result.exitCode, diagnostic).toBe(0);
  expect(JSON.parse(output)).toEqual({
    streams: [{ tags: { title: "Music" } }],
    packets: reference.packets.map((packet, index) => index < 4
      ? { ...packet, tags: { camera: "left" }, side_data_list: [{}] } : packet)
  });
});

it("matches declared IDs across reordered source streams and retains the first source metadata", async () => {
  const plugin = { ...wavAst(), id: "test" };
  const base = plugin.probe(wav, { showPackets: true, showFrames: true });
  const first = base.streams[0]!;
  // Two source streams exchange positions in the second file; a third is unselected.
  vi.spyOn(plugin, "probe").mockImplementation((_bytes, options) => {
    const ids = options?.filename === "/a.wav" ? [10, 20, 30] : [20, 30, 10];
    return { ...base,
      streams: ids.map((id, index) => ({ ...first, index, id: `0x${id.toString(16)}`,
        tags: { language: "eng", title: `${options?.filename}:${id}` } })),
      packets: ids.flatMap((_, index) => base.packets!.map(packet => ({ ...packet, stream_index: index }))),
      frames: ids.flatMap((_, index) => base.frames!.map(frame => ({ ...frame, stream_index: index })))
    };
  });
  const result = await probeConcat(new TextEncoder().encode(
    "stream\nexact_stream_id 20\nstream_meta title Manifest\nstream_meta comment Music\nstream\nexact_stream_id 10\nstream_meta title Other\nfile a.wav\nduration 1\nfile b.wav\nduration 1\n"
  ), "/list", "/", createMediaAstRegistry([plugin]), async () => wav, new MediaBudgetTracker(), true, false, true, true);
  expect(result.streams.map(stream => ({ index: stream.index, tags: stream.tags, packets: stream.nb_read_packets, frames: stream.nb_read_frames }))).toEqual([
    { index: 0, tags: { title: "/a.wav:20", comment: "Music", language: "eng" }, packets: String(base.packets!.length * 2), frames: String(base.frames!.length * 2) },
    { index: 1, tags: { title: "/a.wav:10", language: "eng" }, packets: String(base.packets!.length * 2), frames: String(base.frames!.length * 2) }
  ]);
  expect(result.format.nb_streams).toBe(2);
  for (const [records, source] of [[result.packets!, base.packets!], [result.frames!, base.frames!]] as const) {
    expect(records.length).toBe(source.length * 4);
    expect(records.map(record => record.stream_index)).toEqual([1, 0, 0, 1].flatMap(index => source.map(() => index)));
    expect(records.map(record => record.pts)).toEqual([0, 0, 8000, 8000].flatMap(offset => source.map(record => record.pts! + offset)));
  }
});
