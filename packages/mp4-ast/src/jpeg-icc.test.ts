import assert from "node:assert/strict";
import { it } from "node:test";
import { image2Ast } from "./containers/adapters.js";
import { jpegIccSize } from "./containers/jpeg-icc.js";
import { MediaBudgetTracker } from "./types.js";
import images from "./fixtures/image-probe.json" with { type: "json" };

function segment(index: number, count: number, size = 4): Buffer {
  const bytes = Buffer.alloc(18 + size);
  bytes.set([0xff, 0xe2]);
  bytes.writeUInt16BE(16 + size, 2);
  bytes.write("ICC_PROFILE\0", 4);
  bytes[16] = index;
  bytes[17] = count;
  return bytes;
}

const jpeg = Buffer.from(images.jpeg, "hex");
const profile = segment(1, 1, 2576);
const input = Buffer.concat([jpeg.subarray(0, 2), profile, jpeg.subarray(2)]);

it("keeps ICC and EXIF side data together without changing streams or packets", () => {
  const exif = Buffer.from("ffe1002245786966000049492a0008000000010012010300010000000500000000000000", "hex");
  const bytes = Buffer.concat([input.subarray(0, 2), exif, input.subarray(2)]);
  const result = image2Ast().probe(bytes, { showFrames: true, showPackets: true });
  assert.equal(result.frames![0]!.side_data_list![0]!.side_data_type, "3x3 displaymatrix");
  assert.deepEqual(result.frames![0]!.side_data_list![1], { side_data_type: "ICC profile", size: 2576 });
  assert.equal(result.streams[0]!.side_data_list, undefined);
  assert.equal(result.packets![0]!.side_data_list, undefined);
  assert.equal(image2Ast().probe(input).frames, undefined);
});

it("ignores incomplete, conflicting, duplicate, and truncated ICC sequences", () => {
  for (const segments of [
    [segment(1, 2)], [segment(0, 1)], [segment(2, 1)],
    [segment(1, 2), segment(2, 3)], [segment(1, 2), segment(1, 2)],
    [segment(1, 1), segment(1, 1)], [segment(1, 1).subarray(0, -1)]
  ]) {
    const bytes = Buffer.concat([jpeg.subarray(0, 2), ...segments]);
    assert.equal(jpegIccSize(bytes, new MediaBudgetTracker()), undefined);
  }
});

it("stops at image data and handles marker padding and unrelated APP2 segments", () => {
  const other = segment(1, 1, 100);
  other[4] = 0;
  const bytes = Buffer.concat([jpeg.subarray(0, 2), Buffer.from([255, 255]), other,
    segment(2, 2, 9), segment(1, 2, 7), Buffer.from([255, 218]), segment(1, 1, 100)]);
  assert.equal(jpegIccSize(bytes, new MediaBudgetTracker()), 16);
});

it("accounts only the segment bitmap and checks CPU throughout header processing", () => {
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 2 });
  assert.equal(jpegIccSize(input, budget), 2576);
  budget.allocateMemory(2); // The temporary bitmap was released.
  assert.throws(() => jpegIccSize(input, new MediaBudgetTracker({ maxMemoryBytes: 1 })), /maxMemoryBytes/);
  let checks = 0;
  const stopped = new MediaBudgetTracker();
  stopped.checkCpu = () => { if (++checks === 3) throw new Error("JPEG CPU budget"); };
  assert.throws(() => jpegIccSize(input, stopped), /JPEG CPU budget/);
  assert.equal(checks, 3);
});
