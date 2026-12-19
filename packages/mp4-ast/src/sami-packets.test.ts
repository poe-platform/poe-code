import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { samiAst } from "./containers/sami.js";

// FFmpeg n7.0.2 samidec.c retains each SYNC region up to the next SYNC or </BODY>.
const header = '<SAMI><HEAD><TITLE>Café</TITLE></HEAD><BODY>\r\n';
const payloads = [
  '<SYNC Start=1000><P Class="EN"><B>Café</B><br>next\r\n',
  '<sync start=3000><p>&nbsp;\n',
  '<SYNC Start=4000><P>Other<!--tail-->\n'
];

for (const footer of ['</BODY></SAMI>ignored', '']) {
  it(`retains raw SAMI packets through ${footer ? "BODY end" : "EOF"}`, () => {
    const bytes = new TextEncoder().encode(header + payloads.join("") + footer);
    const plugin = samiAst();
    const doc = plugin.parse(bytes, { decodeSubtitles: false });
    assert.deepEqual(doc.tracks[0]!.samples.map(sample => new TextDecoder().decode(sample.data)), payloads);
    assert.deepEqual(doc.tracks[0]!.decodeErrors, []);
    const probe = plugin.probe(bytes, { showPackets: true });
    assert.equal(probe.packets!.length, payloads.length);
    let offset = Buffer.byteLength(header);
    for (const [index, payload] of payloads.entries()) {
      const size = Buffer.byteLength(payload);
      const sample = doc.tracks[0]!.samples[index]!;
      const packet = probe.packets![index]!;
      assert.equal(sample.offset, offset);
      assert.equal(sample.size, size);
      assert.equal(packet.pos, String(offset));
      assert.equal(packet.size, String(size));
      const data = probe.packetData!.get(`${packet.pos}:${packet.size}`)!;
      assert.deepEqual(data, bytes.subarray(offset, offset + size));
      assert.equal(createHash("sha256").update(data).digest("hex"),
        createHash("sha256").update(payload).digest("hex"));
      offset += size;
    }
    assert.equal(plugin.probe(bytes).packetData, undefined);
    // Rendering still drops clear markers and normalizes emphasis and line breaks.
    assert.deepEqual(plugin.parse(bytes).tracks[0]!.samples.map(sample =>
      new TextDecoder().decode(sample.data)), ['<b>Café</b>\nnext', 'Other<!--tail-->']);
  });
}

it("keeps original packet bytes and positions after a BOM and non-UTF8 text", () => {
  const header = Buffer.from('\uFEFF<SAMI><BODY>');
  const payload = Buffer.concat([Buffer.from('<SYNC Start=1000><P>'), Buffer.from([0xe9, 0xff])]);
  const input = new Uint8Array(Buffer.concat([header, payload, Buffer.from('</BODY></SAMI>')]));
  const probe = samiAst().probe(input, { showPackets: true });
  const packet = probe.packets![0]!;
  assert.equal(packet.pos, String(header.length));
  assert.equal(packet.size, String(payload.length));
  assert.deepEqual(probe.packetData!.get(`${packet.pos}:${packet.size}`), new Uint8Array(payload));
});
