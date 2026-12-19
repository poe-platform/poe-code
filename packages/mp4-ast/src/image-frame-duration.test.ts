import assert from "node:assert/strict";
import { it } from "node:test";
import { image2Ast } from "./containers/adapters.js";

it("reports modern image frame duration fields and preserves packet timing", () => {
  // Independently constructed 1x1 RGB PNG.
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC", "base64");
  const result = image2Ast().probe(png, { showFrames: true, showPackets: true });
  assert.equal(result.streams[0]!.time_base, "1/25");
  assert.equal(result.frames!.length, 1);
  assert.equal(result.packets!.length, 1);
  for (const record of [result.frames![0]!, result.packets![0]!]) {
    assert.equal(record.pts, 0);
    assert.equal(record.pts_time, "0.000000");
    assert.equal(record.duration, 1);
    assert.equal(record.duration_time, "0.040000");
    assert.equal(Object.hasOwn(record, "pkt_duration"), false);
    assert.equal(Object.hasOwn(record, "pkt_duration_time"), false);
  }
});
