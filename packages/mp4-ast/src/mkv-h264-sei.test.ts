import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { it } from 'node:test';
import { probeMkv } from './containers/mkv.js';
import { MediaBudgetTracker } from './types.js';

it('attaches unregistered H.264 SEI only to its Matroska frame without decoding', () => {
  const bytes = readFileSync(new URL('./fixtures/display-unit-ratio.mkv', import.meta.url));
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 4194304, maxInputBytes: bytes.length, maxCpuMs: 1000, maxFrames: 0 });
  const probe = probeMkv(bytes, { budget, showFrames: true, showPackets: true });
  assert.deepEqual(probe.frames?.map(({ pts, side_data_list }) => ({ pts, side_data_list })), [
    { pts: 0, side_data_list: [{ side_data_type: 'H.26[45] User Data Unregistered SEI message' }] },
    { pts: 500, side_data_list: undefined }
  ]);
  assert.ok(probe.streams.every(stream => stream.side_data_list === undefined));
  assert.ok(probe.packets!.every(packet => packet.side_data_list === undefined));
  assert.equal(budget.getStats().decodedFrames, 0);
  assert.equal(probeMkv(bytes).frames, undefined);
});
