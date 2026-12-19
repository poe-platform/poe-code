import assert from "node:assert/strict";
import { it } from "node:test";
import { lrcAst } from "./containers/lrc.js";

it("imports LRC headers as format metadata without changing lyric text", () => {
  const bytes = new TextEncoder().encode(
    "[ti:Verse]\r\n[ar:Band]\r\n[al:Book]\r\n[au:Writer]\r\n[length:02:00]\r\n[00:05.00]end [ti:lyric]\r\n");
  const doc = lrcAst().parse(bytes);
  assert.deepEqual(doc.metadata, {
    title: "Verse", artist: "Band", album: "Book", custom: { author: "Writer", length: "02:00" }
  });
  assert.equal(new TextDecoder().decode(doc.tracks[0]!.samples[0]!.data), "end [ti:lyric]");
  assert.deepEqual(lrcAst().probe!(bytes, {}).format.tags, {
    title: "Verse", artist: "Band", album: "Book", author: "Writer", length: "02:00"
  });
});

for (const header of ["", "[offset:500]\n"]) {
  it(`does not export timing directives as metadata: ${header}`, () => {
    const doc = lrcAst().parse(new TextEncoder().encode(`${header}[00:05.00]end\n`));
    assert.deepEqual(doc.metadata, {});
  });
}

it("preserves empty and colon-containing values and replaces repeated headers", () => {
  const bytes = new TextEncoder().encode(
    "[ti:First]\n[ti:Last]\n[ar:]\n[au: Writer: Name ]\n[length:02:00]\n[00:05.00]end\n");
  assert.deepEqual(lrcAst().parse(bytes).metadata, {
    title: "Last", artist: "", custom: { author: " Writer: Name ", length: "02:00" }
  });
});

it("maps LRC by and ve headers to creator and encoder_version", () => {
  const bytes = new TextEncoder().encode("[by:Alpha]\n[ve:1.0]\n[00:01.20]First\n");
  const doc = lrcAst().parse(bytes);
  assert.deepEqual(doc.metadata, { custom: { creator: "Alpha", encoder_version: "1.0" } });
  assert.deepEqual(lrcAst().probe!(bytes, {}).format.tags, { creator: "Alpha", encoder_version: "1.0" });
  assert.equal(doc.tracks[0]!.samples[0]!.pts, 1200);
  assert.equal(new TextDecoder().decode(doc.tracks[0]!.samples[0]!.data), "First");
});

// Recorded FFprobe 5.1.4 format tags, matching ff_lrc_metadata_conv.
for (const newline of ["\n", "\r\n"]) {
  for (const version of [false, true]) {
    it(`maps LRC re to encoder with version=${version} and newline=${JSON.stringify(newline)}`, () => {
      const bytes = new TextEncoder().encode([
        "[ar:Kay]", "[re:Studio]", ...(version ? ["[ve:1.2]"] : []),
        "[00:01.00]Hello", "[00:03.00]World", ""
      ].join(newline));
      const tags = { artist: "Kay", encoder: "Studio", ...(version ? { encoder_version: "1.2" } : {}) };
      assert.deepEqual(lrcAst().probe!(bytes, {}).format.tags, tags);
      const doc = lrcAst().parse(bytes);
      assert.deepEqual(doc.tracks[0]!.samples.map(sample => [
        sample.pts, sample.duration, new TextDecoder().decode(sample.data)
      ]), [[1000, 2000, "Hello"], [3000, 0xffffffff, "World"]]);
    });
  }
}
