import { expect, it } from "vitest";
import { MediaBudgetTracker, type MediaProbeSourceStream, type MediaProbeStream, type MediaProbePacket } from "@poe-code/mp4-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { formatFfprobeSourceChunks, formatFfprobeResultChunks, type FfprobeFormatOptions } from "./media.js";
import { writeProbeOutput } from "./probe-output.js";

const options: FfprobeFormatOptions = {
  printFormat: "default", showStreams: false, showFormat: false,
  showPackets: false, showFrames: false, showChapters: false, showPrograms: false
};
const stream: MediaProbeStream = {
  index: 0, codec_type: "video", codec_tag_string: "avc1", codec_tag: "0x31637661",
  r_frame_rate: "1/1", avg_frame_rate: "1/1", time_base: "1/1", disposition: {}
};
const packet: MediaProbePacket = {
  codec_type: "audio", stream_index: 0, pts: 0, pts_time: "0.000000", dts: 0, dts_time: "0.000000",
  size: "1", pos: "0", flags: "K_"
};
const sideData = [{ side_data_type: "Replay Gain" }, { side_data_type: "Display Matrix", rotation: 90 }];
// FFmpeg n7.1 uses typed side_datum prefixes in compact output.
const replayGain = {
  default: "[STREAM]\n[SIDE_DATA]\nside_data_type=Replay Gain\n[/SIDE_DATA]\n[/STREAM]\n",
  csv: "stream,Replay Gain\n",
  compact: "stream|side_datum/replay_gain:side_data_type=Replay Gain\n",
  flat: 'streams.stream.0.side_data_list.side_data.0.side_data_type="Replay Gain"\n',
  json: '{\n    "streams": [\n        {\n            "side_data_list": [\n                {\n                    "side_data_type": "Replay Gain"\n                }\n            ]\n        }\n    ]\n}\n'
};
const projected = {
  default: "[PACKET]\n[SIDE_DATA]\nskip_samples=1024\n[/SIDE_DATA]\n[/PACKET]\n[STREAM]\n[SIDE_DATA]\n[/SIDE_DATA]\n[SIDE_DATA]\nrotation=90\n[/SIDE_DATA]\n[/STREAM]\n",
  csv: "packet,1024\nstream,,90\n",
  compact: "packet|side_datum/skip_samples:skip_samples=1024\nstream||side_datum/display_matrix:rotation=90\n",
  flat: "packets.packet.0.side_data_list.side_data.0.skip_samples=1024\nstreams.stream.0.side_data_list.side_data.1.rotation=90\n"
};

for (const printFormat of ["default", "csv", "compact", "flat", "json"] as const) {
  it(`retains the selected Replay Gain row in ${printFormat}`, async () => {
    const probe = { streams: [{ ...stream, side_data_list: [sideData[0]!] }], chapters: [] };
    const opts = { ...options, printFormat, showEntries: "stream_side_data=side_data_type" };
    let output = "";
    for await (const part of formatFfprobeSourceChunks(probe, opts)) output += part;
    expect(output).toBe(replayGain[printFormat]);
  });

  it(`projects Display Matrix and Skip Samples fields in ${printFormat}`, async () => {
    const probe = {
      streams: [{ ...stream, side_data_list: sideData }], chapters: [],
      packets: [{ ...packet, side_data_list: [{ side_data_type: "Skip Samples", skip_samples: 1024, discard_padding: 0 }] }]
    };
    let output = "";
    for await (const part of formatFfprobeSourceChunks(probe, {
      ...options, printFormat, showPackets: true, showEntries: "packet=:packet_side_data=skip_samples:stream_side_data=rotation"
    })) output += part;
    if (printFormat === "json") expect(JSON.parse(output)).toEqual({
      packets: [{ side_data_list: [{ skip_samples: 1024 }] }], streams: [{ side_data_list: [{}, { rotation: 90 }] }]
    });
    else expect(output).toBe(projected[printFormat]);
  });

  it(`keeps empty side-data lists empty in ${printFormat}`, async () => {
    let output = "";
    for await (const part of formatFfprobeSourceChunks({
      streams: [{ ...stream, side_data_list: [] }], chapters: []
    }, { ...options, printFormat, showEntries: "stream_side_data=side_data_type" })) output += part;
    if (printFormat === "json") expect(JSON.parse(output)).toEqual({ streams: [{ side_data_list: [] }] });
    else expect(output).toBe({ default: "[STREAM]\n[/STREAM]\n", csv: "stream\n", compact: "stream\n", flat: "" }[printFormat]);
  });
}

it.each([
  ["default=nw=1:nk=1", "90\n"],
  ["csv=p=0:nk=0:s=;", "side_datum/display_matrix:rotation=90\n"],
  ["compact=p=0:nk=1:s=;", "90\n"],
  ["flat=h=0:s=_", "stream_0_side_data_0_rotation=90\n"]
])("shares side-data rendering with the synchronous %s writer", (printFormat, expected) => {
  expect([...formatFfprobeResultChunks({ streams: [{ ...stream, side_data_list: [sideData[1]!] }], chapters: [] }, {
    ...options, printFormat, showEntries: "stream_side_data=rotation"
  })].join("")).toBe(expected);
});

for (const printFormat of ["default", "csv", "compact", "flat"]) {
  it(`stops ${printFormat} side-data projection at the output limit and closes its stream`, async () => {
    let retired = false, published = 0;
    const visited = new Set<number>();
    const rows = sideData.map((row, index) => ({ get side_data_type() { visited.add(index); return row.side_data_type; } }));
    async function* streams(): AsyncGenerator<MediaProbeSourceStream> {
      try { yield { ...stream, side_data_list: rows }; }
      finally { retired = true; }
    }
    const budget = new MediaBudgetTracker({ maxOutputBytes: 18 });
    const parts = formatFfprobeSourceChunks({ streams: streams(), chapters: [] }, {
      ...options, printFormat, showEntries: "stream_side_data=side_data_type"
    });
    await expect(writeProbeOutput({
      command: "ffprobe", ...createCommandArguments([]), cwd: "/", env: {},
      fs: createMemoryFuseFileSystem(), signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {} }, stderr: { async write() {} },
      stdout: { async write(chunk) { published += chunk.length; } }
    }, parts, total => budget.checkOutputBytes(total))).rejects.toThrow("maxOutputBytes");
    expect([...visited]).toEqual([0]);
    expect(retired).toBe(true);
    expect(published).toBe(0);
  });
}
