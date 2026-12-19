import { expect, it } from "vitest";
import { parseConcatManifest } from "./concat.js";

it("binds the declared PCM codec and audio type to stream zero", () => {
  const manifest = parseConcatManifest(`ffconcat version 1.0
stream
exact_stream_id 0
stream_codec pcm_s16le
file a.wav
duration 1
file b.wav
duration 1
`, "/", true);
  expect(manifest.streamIds).toEqual([0]);
  expect(manifest.streamCodecs).toEqual([{ name: "pcm_s16le", type: "audio" }]);
  expect(manifest.segments.map(segment => segment.path)).toEqual(["/a.wav", "/b.wav"]);
});

it("keeps codec declarations attached to their stream and lets the last declaration win", () => {
  const manifest = parseConcatManifest(`stream
stream_codec pcm_s16le
stream_codec 'flac'
stream
exact_stream_id 7
stream_codec h264
stream
stream_codec subrip
stream
`, "/", true);
  expect(manifest.streamIds).toEqual([0, 7, 0, 0]);
  expect(manifest.streamCodecs).toEqual([
    { name: "flac", type: "audio" },
    { name: "h264", type: "video" },
    { name: "subrip", type: "subtitle" },
    undefined
  ]);
});

it.each([
  ["stream_codec pcm_s16le", "Line 1: stream_codec without stream"],
  ["stream\nstream_codec", "Line 2: string required"],
  ["stream\nstream_codec no_such_codec", "Line 2: codec 'no_such_codec' not found"],
  ["stream\nstream_codec PCM_S16LE", "Line 2: codec 'PCM_S16LE' not found"]
])("rejects invalid codec declarations: %s", (text, message) => {
  expect(() => parseConcatManifest(text, "/", true)).toThrow(message);
});
