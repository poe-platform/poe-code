import assert from "node:assert/strict";
import { it } from "node:test";
import { vplayerAst } from "./containers/vplayer.js";

it("preserves the VPlayer codec identity without changing subtitle packets", () => {
  const bytes = new TextEncoder().encode("0:00:01:First|line\n0:00:03:Last & final\n0:00:06:Closing\n");
  const plugin = vplayerAst();
  assert.equal(plugin.detect(bytes), true);
  const track = plugin.parse(bytes).tracks[0]!;
  assert.equal(track.type, "subtitle");
  assert.deepEqual(track.codecDescriptions, [{ formatFourCC: "text", codecName: "vplayer" }]);
  const probe = plugin.probe(bytes, { showPackets: true });
  assert.equal(probe.format.format_name, "vplayer");
  assert.equal(probe.streams[0]!.codec_name, "vplayer");
  assert.equal(probe.streams[0]!.codec_type, "subtitle");
  assert.equal(probe.streams[0]!.time_base, "1/1000");
  assert.deepEqual(probe.packets!.map(packet => [packet.pts, packet.dts, packet.duration, packet.size]), [
    [1000, 1000, 2000, "10"],
    [3000, 3000, 3000, "12"],
    [6000, 6000, 0, "7"]
  ]);
});
