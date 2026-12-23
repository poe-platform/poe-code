import assert from "node:assert/strict";
import { it } from "node:test";
import { parseY4m, serializeY4m } from "./containers/adapters.js";

for (const chroma of ["420jpeg XYSCSS=420JPEG", "mono"]) {
  for (const [source, range, expected] of [["LIMITED", 2, "FULL"], ["FULL", 1, "LIMITED"]] as const) {
    it(`writes ${chroma} output range ${expected} over source ${source} without changing samples`, () => {
      const header = `YUV4MPEG2 W2 H2 F2:1 Ip A1:1 C${chroma} XCOLORRANGE=`;
      const samples = Buffer.from(chroma === "mono" ? "0010ebff" : "0010ebff4080", "hex");
      const frames = Buffer.concat([Buffer.from("FRAME\n"), samples, Buffer.from("FRAME\n"), samples]);
      const input = Buffer.concat([Buffer.from(`${header}${source}\n`), frames]);
      const doc = parseY4m(input);
      const track = doc.tracks[0]!;
      const output = serializeY4m({ ...doc, tracks: [{ ...track,
        codecDescriptions: [{ ...track.codecDescriptions[0]!, colorMetadata: { range } }]
      }] });
      assert.deepEqual(Buffer.from(output), Buffer.concat([Buffer.from(`${header}${expected}\n`), frames]));
      assert.deepEqual(input, Buffer.concat([Buffer.from(`${header}${source}\n`), frames]));
    });
  }
}
