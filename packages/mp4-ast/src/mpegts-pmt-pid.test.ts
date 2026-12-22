import assert from "node:assert/strict";
import { it } from "node:test";
import { crc32Be } from "safe-bash-checksum-engine/crc32-be";
import { createSyntheticMp4, parseMp4, serializeMpegTs } from "./index.js";

const doc = parseMp4(createSyntheticMp4({ width: 16, height: 16, frameCount: 3, includeAudio: true }));

it("moves every PAT reference and PMT packet without changing elementary packets", () => {
  const baseline = serializeMpegTs(doc, { patPmtAtFrames: true });
  for (const mpegtsPmtStartPid of [32, 600, 2560, 8186]) {
    const actual = serializeMpegTs(doc, { mpegtsPmtStartPid, patPmtAtFrames: true });
    assert.equal(actual.length, baseline.length);
    let pats = 0, pmts = 0;
    for (let offset = 0; offset < actual.length; offset += 188) {
      const packet = actual.subarray(offset, offset + 188);
      const original = baseline.subarray(offset, offset + 188);
      const pid = ((packet[1]! & 31) << 8) | packet[2]!;
      const originalPid = ((original[1]! & 31) << 8) | original[2]!;
      if (originalPid === 0) {
        pats++;
        assert.equal(pid, 0);
        const section = packet.subarray(5, 21);
        assert.equal(((section[10]! & 31) << 8) | section[11]!, mpegtsPmtStartPid);
        assert.equal(crc32Be(section, 0xffffffff), 0);
      } else if (originalPid === 4096) {
        pmts++;
        assert.equal(pid, mpegtsPmtStartPid);
        assert.equal(packet[1]! & 0xe0, original[1]! & 0xe0);
        assert.deepEqual(packet.subarray(3), original.subarray(3));
      } else assert.deepEqual(packet, original);
    }
    assert.ok(pats > 1);
    assert.equal(pmts, pats);
  }
});

it("keeps elementary PID selection independent and rejects collisions and invalid PMT PIDs", () => {
  assert.doesNotThrow(() => serializeMpegTs(doc, { mpegtsStartPid: 4096, mpegtsPmtStartPid: 600 }));
  for (const mpegtsPmtStartPid of [31, 8187, -1, NaN, Infinity, 1.5, 256, 257]) {
    assert.throws(() => serializeMpegTs(doc, { mpegtsPmtStartPid }), /PID|mpegts_pmt_start_pid/);
  }
  assert.throws(() => serializeMpegTs(doc, { mpegtsStartPid: 599, mpegtsPmtStartPid: 600 }), /PID/);
});
