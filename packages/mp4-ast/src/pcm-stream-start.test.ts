import assert from "node:assert/strict";
import { it } from "node:test";
import { ircamAst } from "./containers/ircam.js";
import { nistSphereAst } from "./containers/nistsphere.js";
import cases from "./fixtures/ircam-nistsphere-frame-duration.json" with { type: "json" };

// FFprobe leaves IRCAM/SPHERE stream starts unknown even when packet PTS is zero.
for (const { name, inputHex, expected } of cases) {
  for (const options of [{}, { showPackets: true }, { showFrames: true }, { showPackets: true, showFrames: true }]) {
    it(`omits undeclared ${name} stream starts with ${JSON.stringify(options)}`, () => {
      const bytes = Buffer.from(inputHex, "hex");
      const ast = name.startsWith("ircam/") ? ircamAst() : nistSphereAst();
      const probe = ast.probe(bytes, options);
      assert.equal(probe.streams[0]!.start_pts, undefined);
      assert.equal(probe.streams[0]!.start_time, undefined);
      assert.equal(probe.streams[0]!.sample_rate, "8000");
      if (options.showPackets) {
        assert.deepEqual(probe.packets?.map(({ pts, pts_time, dts, dts_time, duration, duration_time }) =>
          ({ pts, pts_time, dts, dts_time, duration, duration_time })),
        expected.frames.map(frame => ({ ...frame, pts_time: "0.000000", dts: 0, dts_time: "0.000000" })));
      }
      if (options.showFrames) {
        assert.deepEqual(probe.frames?.map(({ pts, pts_time, duration, duration_time }) =>
          ({ pts, pts_time, duration, duration_time })),
        expected.frames.map(frame => ({ ...frame, pts_time: "0.000000" })));
      }
    });
  }
}
