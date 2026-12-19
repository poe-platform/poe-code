import assert from "node:assert/strict";
import { it } from "node:test";
import pngFixtures from "./fixtures/ico-png-formats.json" with { type: "json" };
import bmpFixtures from "./fixtures/ico-bmp-formats.json" with { type: "json" };
import { icoAst } from "./containers/ico.js";

// Recorded FFprobe WASM 5.1.4: ICO packets have no timestamps or duration.
for (const { name, inputHex, formats } of [...pngFixtures, ...bmpFixtures]) {
  it(`omits ${name} ICO packet timing while retaining stream identity and keyframes`, () => {
    const probe = icoAst().probe(Buffer.from(inputHex, "hex"), { showPackets: true });
    assert.deepEqual(probe.packets?.map(({ stream_index, flags }) => ({ stream_index, flags })),
      formats.map((_, stream_index) => ({ stream_index, flags: "K__" })));
    for (const packet of probe.packets!) {
      for (const field of ["pts", "pts_time", "dts", "dts_time", "duration", "duration_time"]) {
        assert.equal(Object.hasOwn(packet, field), false, field);
      }
    }
  });
}
