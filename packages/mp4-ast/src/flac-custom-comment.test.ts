import assert from "node:assert/strict";
import { it } from "node:test";
import { encodeWav, parseAudio } from "@poe-code/audio-ast";
import { flacAst, wavAst } from "./containers/adapters.js";

for (const channels of [1, 2]) for (const name of ["custom", "CUSTOM"]) {
  it(`preserves literal ${name} comments when encoding ${channels}-channel FLAC`, () => {
    const channelData = Array.from({ length: channels }, (_, channel) =>
      Float64Array.from({ length: 193 }, (_, i) => ((733 * (i + channel) % 32001) - 16000) / 32768));
    const input = encodeWav({ sampleRate: 8000, channels: channelData }, { bitsPerSample: 16 });
    const doc = wavAst().parse(input);
    const value = name === "custom" ? "Zażółć 😀=音" : "test";
    const bytes = flacAst().serialize(doc, { audioCodec: "flac", metadata: {
      custom: { custom: value, "X-Note": "one", LABEL: "test", title: "shadowed" },
      title: "Zażółć 😀=音", trackNumber: "2", discNumber: "1", albumArtist: "Group", comment: "Note",
      keyOrder: ["custom", "title"], keySpellings: { custom: name, title: "TITLE" }
    } });
    const records = parseAudio(bytes).nodes.filter(node => node.type === "VORBIS_COMMENT")
      .flatMap(node => node.fields!.comments as string[]);
    assert.deepEqual(records.sort(), [
      `${name}=${value}`, "X-Note=one", "LABEL=test", "TITLE=Zażółć 😀=音",
      "TRACKNUMBER=2", "DISCNUMBER=1", "ALBUMARTIST=Group", "DESCRIPTION=Note"
    ].sort());
    assert.deepEqual(flacAst().parse(bytes).tracks[0]!.decodedAudio!.channelData, channelData);
  });
}
