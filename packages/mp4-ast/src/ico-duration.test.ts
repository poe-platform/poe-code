import assert from "node:assert/strict";
import { it } from "node:test";
import fixtures from "./fixtures/ico-bmp-formats.json" with { type: "json" };
import { icoAst } from "./containers/ico.js";

// Recorded FFprobe WASM 5.1.4: ICO images declare no timeline or frame count.
for (const { name, inputHex, formats } of fixtures) {
  it(`omits inferred ${name} ICO timing while retaining image and packet counts`, () => {
    const bytes = Buffer.from(inputHex, "hex");
    const probe = icoAst().probe(bytes, { showPackets: true, showFrames: true });
    assert.equal(probe.format.size, String(bytes.length));
    assert.equal(probe.format.nb_streams, formats.length);
    assert.equal(probe.format.duration, undefined);
    assert.equal(probe.format.bit_rate, undefined);
    assert.equal(probe.packets?.length, formats.length);
    assert.equal(probe.frames?.length, formats.length);
    for (const stream of probe.streams) {
      assert.equal(stream.duration, undefined);
      assert.equal(stream.duration_ts, undefined);
      assert.equal(stream.bit_rate, undefined);
      assert.equal(stream.nb_frames, undefined);
      assert.equal(stream.nb_read_frames, "1");
      assert.equal(stream.nb_read_packets, "1");
    }
  });
}
