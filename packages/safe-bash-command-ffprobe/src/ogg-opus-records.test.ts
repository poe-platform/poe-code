import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { oggCrc } from "@poe-code/audio-ast";
import type { MediaResourceLimits } from "@poe-code/mp4-ast";
import { createFfprobeCommand } from "./media.js";

const bytes = readFileSync(new URL("./fixtures/mp4-ast/opus-remux.ogg", import.meta.url));
// Recorded FFprobe 5.1.4 rows: 38 packets, a 312-sample pre-skip and 168-sample tail trim.
const sizes = [307, 177, 182, 185, 180, 185, 184, 183, 186, 187, 189, 189, 188, 189, 188, 189,
  189, 188, 189, 188, 189, 189, 188, 189, 188, 189, 189, 188, 189, 188, 189, 189, 188, 189, 188, 189, 189, 317];
const packets = sizes.map((size, index) => ({
  pts: index * 960 - 312, dts: index * 960 - 312, duration: index === 37 ? 792 : 960,
  size: String(size), pos: "152",
  ...(index === 0 || index === 37 ? { side_data_list: [{ side_data_type: "Skip Samples",
    skip_samples: index === 0 ? 312 : 0, discard_padding: index === 37 ? 168 : 0 }] } : {})
}));
const frames = sizes.map((size, index) => ({
  pts: Math.max(0, index * 960 - 312), pkt_dts: Math.max(0, index * 960 - 312),
  best_effort_timestamp: Math.max(0, index * 960 - 312), pkt_pos: "152", pkt_size: String(size),
  nb_samples: index === 0 ? 648 : index === 37 ? 792 : 960,
  sample_fmt: "fltp", channels: 1, channel_layout: "mono"
}));
const cases = [
  { args: ["-show_entries", "packet=pts,dts,duration,size,pos:packet_side_data=side_data_type,skip_samples,discard_padding"], expected: { packets } },
  { args: ["-show_entries", "frame=pts,pkt_dts,best_effort_timestamp,pkt_pos,pkt_size,nb_samples,sample_fmt,channels,channel_layout"], expected: { frames } },
  { args: ["-count_frames", "-count_packets", "-show_entries", "stream=index,nb_read_frames,nb_read_packets"],
    expected: { programs: [], stream_groups: [], streams: [{ index: 0, nb_read_frames: "38", nb_read_packets: "38" }] } }
];

async function probe(inputBytes: Uint8Array, args: string[], limits: MediaResourceLimits = {}) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/in.ogg", inputBytes);
  let output = "", diagnostic = "";
  const result = await createFfprobeCommand({ limits: {
    maxInputBytes: inputBytes.length, maxMemoryBytes: 8 * 1024 * 1024,
    maxOutputBytes: 65536, maxCpuMs: 1000, ...limits
  } }).execute({
    command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
    signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() {
      if (args.at(-1) === "pipe:0") for (let offset = 0; offset < inputBytes.length; offset += 97) yield inputBytes.subarray(offset, offset + 97);
    } },
    stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
    stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
  });
  return { ...result, output, diagnostic };
}

for (const [index, { args: projection, expected }] of cases.entries()) {
  for (const selector of [[], ["-select_streams", "a"]]) {
    for (const input of ["/in.ogg", "pipe:0"]) {
      it(`enumerates Opus records for projection ${index}, selector ${selector}, input ${input}`, async () => {
        const result = await probe(bytes, ["-v", "error", ...selector, ...projection, "-of", "json", input]);
        expect(result.exitCode, result.diagnostic).toBe(0);
        expect(JSON.parse(result.output)).toEqual(expected);
      });
    }
  }
}

for (const limits of [{ maxSamplesPerTrack: 37 }, { maxMemoryBytes: 1 }, { maxOutputBytes: 32 }]) {
  it(`enforces ${Object.keys(limits)[0]} before publishing Opus records`, async () => {
    const result = await probe(bytes, [...cases[0]!.args, "-of", "json", "/in.ogg"], limits);
    expect(result.exitCode).not.toBe(0);
    expect(result.diagnostic).toContain(Object.keys(limits)[0]);
    expect(result.output).toBe("");
  });
}

it("keeps metadata-only probing independent of packet admission", async () => {
  const result = await probe(bytes, ["-show_entries", "stream=codec_name", "-of", "json", "/in.ogg"], { maxSamplesPerTrack: 0 });
  expect(result.exitCode, result.diagnostic).toBe(0);
  expect(JSON.parse(result.output).streams).toEqual([{ codec_name: "opus" }]);
});

it("retains the start page for a packet continued onto another page", async () => {
  const originalHeader = bytes.subarray(152, 179);
  function page(lacing: Uint8Array, payload: Uint8Array, sequence: number, flags: number, granule: bigint) {
    const result = new Uint8Array(27 + lacing.length + payload.length);
    result.set(originalHeader); result[5] = flags; result[26] = lacing.length;
    result.set(lacing, 27); result.set(payload, 27 + lacing.length);
    const view = new DataView(result.buffer);
    view.setBigUint64(6, granule, true); view.setUint32(18, sequence, true);
    view.setUint32(22, oggCrc(result), true);
    return result;
  }
  const first = page(Uint8Array.of(255), bytes.subarray(219, 474), 2, 0, 0xffffffffffffffffn);
  const last = page(bytes.subarray(180, 219), bytes.subarray(474), 3, 5, 36312n);
  const continued = new Uint8Array(152 + first.length + last.length);
  continued.set(bytes.subarray(0, 152)); continued.set(first, 152); continued.set(last, 152 + first.length);
  const result = await probe(continued, ["-f", "ogg", ...cases[0]!.args, "-of", "json", "/in.ogg"]);
  expect(result.exitCode, result.diagnostic).toBe(0);
  expect(JSON.parse(result.output)).toEqual({ packets: packets.map((packet, index) => ({ ...packet,
    pos: String(index === 0 ? 152 : 152 + first.length) })) });
});
