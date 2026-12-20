import { expect, it } from "vitest";
import type { MediaProbeFrame } from "@poe-code/mp4-ast";
import { formatFfprobeResultChunks, formatFfprobeSourceChunks } from "./media.js";

// FFprobe 5.1.4 recorded results; n7.0.2 emits a section for every frame side-data record.
const sideData = { side_data_type: "H.26[45] User Data Unregistered SEI message" };
const frame: MediaProbeFrame = { media_type: "video", stream_index: 0, width: 32 };

it.each([
  ["frame=width", {}],
  ["frame=width:frame_side_data=", {}],
  ["frame=width:frame_side_data=side_data_type", sideData],
  ["frame=width:frame_side_data", sideData]
])("preserves frame side-data rows selected by %s", async (showEntries, selected) => {
  const frames = [{ ...frame, side_data_list: [sideData] }, frame];
  const options = {
    showEntries, printFormat: "json", showStreams: false, showFormat: false,
    showPackets: false, showFrames: false, showChapters: false, showPrograms: false
  };
  const expected = { frames: [{ width: 32, side_data_list: [selected] }, { width: 32 }] };
  const sync = [...formatFfprobeResultChunks({ streams: [], chapters: [], frames }, options)].join("");
  expect(JSON.parse(sync)).toEqual(expected);

  let output = "";
  for await (const part of formatFfprobeSourceChunks({
    streams: [], chapters: [], frames: (async function* () { yield* frames; })()
  }, options)) output += part;
  expect(JSON.parse(output)).toEqual(expected);
});
