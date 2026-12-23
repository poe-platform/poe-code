import assert from 'node:assert/strict';
import { test } from 'node:test';
import { concatBytes, encodeFourCC, makeBox, makeFullBox, MediaBudgetTracker, probeMp4, probeMp4Source } from './index.js';

const text = (value: string) => new TextEncoder().encode(value);
// Native FFmpeg 7.0.2 places these NUL-terminated strings after the full-box header.
const role = (value = 'forced-subtitle', scheme = 'urn:mpeg:dash:role:2011') =>
  makeFullBox('kind', 0, 0, text(`${scheme}\0${value}\0`));

function subtitle(id: number, enabled: boolean, metadata: Uint8Array) {
  const header = new Uint8Array(80), view = new DataView(header.buffer);
  view.setUint32(8, id);
  view.setUint32(36, 65536);
  view.setUint32(52, 65536);
  view.setUint32(68, 1073741824);
  const entry = new Uint8Array(38);
  entry[7] = 1; // data reference; tx3g displayFlags stay zero.
  return makeBox('trak', concatBytes([
    makeFullBox('tkhd', 0, enabled ? 3 : 2, header),
    makeBox('mdia', concatBytes([
      makeFullBox('hdlr', 0, 0, concatBytes([new Uint8Array(4), encodeFourCC('sbtl'), new Uint8Array(12)])),
      makeBox('minf', makeBox('stbl', makeFullBox('stsd', 0, 0,
        concatBytes([new Uint8Array([0, 0, 0, 1]), makeBox('tx3g', entry)]))))
    ])),
    metadata
  ]));
}

function fixture(first: Uint8Array, second: Uint8Array, global: Uint8Array = new Uint8Array()) {
  return makeBox('moov', concatBytes([subtitle(7, true, first), subtitle(19, false, second), global]));
}

for (const reader of ['resident', 'source']) {
  test(`${reader} MP4 probe scopes forced-subtitle roles to their track and preserves default`, async () => {
    const absent = new Uint8Array(), forced = makeBox('udta', role());
    const cases = [
      { first: absent, second: forced, expected: [0, 1] },
      { first: forced, second: absent, expected: [1, 0] },
      { first: absent, second: absent, expected: [0, 0] },
      { first: absent, second: absent, global: forced, expected: [0, 0] },
      { first: role(), second: absent, expected: [0, 0] },
      { first: makeBox('udta', concatBytes([role('main'), role()])), second: absent, expected: [1, 0] },
      ...[
        role('main'), role('forced-subtitle', 'other-scheme'), role('forced-subtitle-extra'),
        makeFullBox('kind', 0, 0, text('urn:mpeg:dash:role:2011\0forced-subtitle')),
        makeBox('kind', new Uint8Array(3))
      ].map(invalid => ({ first: makeBox('udta', invalid), second: absent, expected: [0, 0] }))
    ];
    for (const scenario of cases) {
      const bytes = fixture(scenario.first, scenario.second, scenario.global);
      const probe = reader === 'resident' ? probeMp4(bytes) : await probeMp4Source({
        size: bytes.length,
        async read(offset, length) { assert.ok(length <= 96); return bytes.slice(offset, offset + Math.min(length, 7)); }
      });
      const rows = [];
      for await (const stream of probe.streams) {
        assert.equal(stream.codec_name, 'mov_text');
        assert.ok(Object.entries(stream.disposition).every(([key, value]) => ['default', 'forced'].includes(key) || value === 0));
        rows.push({ index: stream.index, codec_type: stream.codec_type,
          disposition: { default: stream.disposition.default, forced: stream.disposition.forced } });
      }
      // Recorded native projection, with only the forced role remapped between subtitle positions.
      assert.deepEqual(rows, scenario.expected.map((forced, index) => ({ index, codec_type: 'subtitle',
        disposition: { default: index === 0 ? 1 : 0, forced } })));
    }
  });
}

test('source MP4 role reads remain bounded and cancellable with large unknown metadata', async () => {
  const bytes = fixture(makeBox('udta', concatBytes([
    makeFullBox('kind', 0, 0, new Uint8Array(100_000).fill(65)), role()
  ])), new Uint8Array());
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 1024 });
  const controller = new AbortController();
  let cancel = false;
  const source = { size: bytes.length, async read(offset: number, length: number) {
    assert.ok(length <= 96);
    if (cancel && length > 16 && bytes[offset] === 0 && bytes[offset + 4] === 65) controller.abort(new Error('cancel role read'));
    return bytes.slice(offset, offset + length);
  } };
  const probe = await probeMp4Source(source, { budget, signal: controller.signal });
  const streams = [];
  for await (const stream of probe.streams) streams.push(stream);
  assert.equal(streams[0]!.disposition.forced, 1);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
  cancel = true;
  await assert.rejects(async () => { for await (const stream of probe.streams) void stream; }, /cancel role read/);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
  await assert.rejects(probeMp4Source(source, { limits: { maxCpuMs: -1 } }), /maxCpuMs/);
});
