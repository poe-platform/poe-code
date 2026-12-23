import { expect, it } from "vitest";
import { encodeWav, parseAudio } from "@poe-code/audio-ast";
import { wavAst } from "@poe-code/mp4-ast";
import { formatAudioProbe, parseArguments } from "./probe.js";
import { formatTaggedAudio, type StoredAudioTags } from "./tag-format.js";
import { formatFfprobeResult, formatFfprobeSourceChunks } from "./media.js";

const bytes = encodeWav({ sampleRate: 8000, channels: [new Float64Array(1)] });
const audio = parseAudio(bytes);
const media = wavAst().probe(bytes);
// Recorded FFprobe 7.0.2 flat key components; punctuation never adds hierarchy.
const keys = [["My Key", "My_Key"], ["x.y", "x_y"], ["a-b", "a_b"],
  ["ABC", "ABC"], ["1", "1"], ["a_b", "a_b"], ["a/b", "a_b"]] as const;
const value = "value.with-punctuation and spaces";

for (const route of ["audio", "stored", "media"] as const) {
  for (const writer of ["flat", "flat=sep_char=-", "json"]) {
    it(`normalizes only flat tag components through ${route}/${writer}`, async () => {
      for (const [key, normalized] of keys) {
        const tags = { [key]: value };
        const args = ["-of", writer, "-show_entries", "format_tags", "input.wav"];
        const options = { printFormat: writer, showEntries: "format_tags", showStreams: false,
          showFormat: false, showPackets: false, showFrames: false, showChapters: false, showPrograms: false };
        let output = "";
        if (route === "audio") output = formatAudioProbe({ ...audio, tags }, bytes.length, parseArguments(args));
        else if (route === "stored") {
          const stored: StoredAudioTags = { count: 1, async *entries() {
            yield { key: async function* () { for (const part of key) yield part; },
              text: async function* () { yield value; } };
          } };
          for await (const part of formatTaggedAudio(audio, bytes.length, args, stored)) output += part;
        } else {
          const probe = { ...media, format: { ...media.format, tags } };
          output = formatFfprobeResult(probe, options);
        }
        if (writer === "json") expect(JSON.parse(output)).toEqual({ format: { tags } });
        else {
          const separator = writer === "flat" ? "." : "-";
          expect(output).toBe(`format${separator}tags${separator}${normalized}="${value}"\n`);
        }
      }
    });
  }
}

it("preserves stream hierarchy options through the source writer", async () => {
  const probe = { ...media, streams: media.streams.map(stream => ({ ...stream, tags: { "x.y": value } })) };
  let output = "";
  for await (const part of formatFfprobeSourceChunks(probe, {
    printFormat: "flat=h=0:s=-", showEntries: "stream_tags", showStreams: false,
    showFormat: false, showPackets: false, showFrames: false, showChapters: false, showPrograms: false
  })) output += part;
  expect(output).toBe(`stream-0-tags-x_y="${value}"\n`);
});

it("normalizes a stored key incrementally and retires it on early return", async () => {
  let read = 0, valuesRead = 0, closed = false;
  const tags: StoredAudioTags = { count: 1, async *entries() {
    yield { key: async function* () {
      try { for (let i = 0; i < 10000; i++) { read++; yield "x.y "; } }
      finally { closed = true; }
    }, text: async function* () { valuesRead++; yield value; } };
  } };
  const output = formatTaggedAudio(audio, bytes.length, ["-of", "flat", "-show_entries", "format_tags", "input.wav"], tags);
  try {
    expect((await output.next()).value).toBe("format.tags.");
    expect((await output.next()).value).toBe("x_y_");
    expect(read).toBe(1);
    expect(valuesRead).toBe(0);
  } finally { await output.return(undefined); }
  expect(closed).toBe(true);
});
