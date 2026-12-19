import assert from "node:assert/strict";
import { it } from "node:test";
import { parseMkv, probeMkv, serializeMkv } from "./containers/mkv.js";
import fixtures from "./fixtures/mkv-png-covers.json" with { type: "json" };

for (const fixture of fixtures) it(`classifies the PNG in ${fixture.name} attachments without changing their order or bytes`, () => {
  const bytes = Buffer.from(fixture.inputHex, "hex");
  const document = parseMkv(bytes, { limits: fixture.limits });
  const probe = probeMkv(bytes, { limits: fixture.limits });
  const cover = probe.streams.at(-1)!;
  assert.equal(probe.format.nb_streams, fixture.name === "cover" ? 4 : 6);
  assert.equal(cover.index, probe.streams.length - 1);
  assert.equal(cover.codec_type, "video");
  assert.equal(cover.codec_name, "png");
  assert.equal(cover.width, 2);
  assert.equal(cover.height, 1);
  assert.equal(cover.disposition?.attached_pic, 1);
  assert.equal(cover.extradata_size, undefined);
  assert.equal(cover.codecData, undefined);
  assert.deepEqual(cover.tags, document.attachments.at(-1)!.tags);
  const copied = parseMkv(serializeMkv(document));
  assert.deepEqual(copied.attachments.map(file => file.tags), document.attachments.map(file => file.tags));
  assert.deepEqual(copied.attachments.map(file => [...file.data]), document.attachments.map(file => [...file.data]));
});
