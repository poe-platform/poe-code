import { expect, it } from "vitest";
import { oggIdentification, oggStream } from "./ogg-stream.js";

// Vorbis I channel assignments and RFC 7845 mapping families 0 and 1.
for (const [channels, mask] of [[1, 4], [2, 3], [3, 7], [4, 51], [5, 55], [6, 63], [7, 1807], [8, 1599], [9, 0]] as const) {
  for (const codec of ["vorbis", "opus"]) for (const family of codec === "vorbis" ? [0] : [0, 1, 255]) {
    if (codec === "opus" && family === 0 && channels > 2) continue;
    it(`retains the speaker mask for ${codec} with ${channels} channels and mapping ${family}`, () => {
      const head = new Uint8Array(codec === "vorbis" ? 30 : family === 0 ? 19 : 21 + channels);
      const view = new DataView(head.buffer);
      if (codec === "vorbis") {
        head.set([1, ...new TextEncoder().encode("vorbis")]);
        head[11] = channels; view.setUint32(12, 48000, true); head[29] = 1;
      } else {
        head.set(new TextEncoder().encode("OpusHead"));
        head[8] = 1; head[9] = channels; head[18] = family;
        if (family !== 0) { head[19] = channels; for (let i = 0; i < channels; i++) head[21 + i] = i; }
      }
      expect(oggStream(oggIdentification(head), 48000n, 100).channelMask).toBe(family === 255 ? 0 : mask);
    });
  }
}
