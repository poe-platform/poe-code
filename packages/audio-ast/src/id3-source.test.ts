import { expect, it } from "vitest";
import { encodeId3, parseId3 } from "./id3.js";
import { probeId3Source, readId3Text, readId3Picture, type Id3TextSpan } from "./id3-source.js";

function source(bytes: Uint8Array) {
  return { size: bytes.length, async read(offset: number, length: number) { expect(length).toBeLessThanOrEqual(16384); return bytes.slice(offset, offset + length); } };
}
function sync(n: number) { return [n >>> 21 & 127, n >>> 14 & 127, n >>> 7 & 127, n & 127]; }
function fixture(version: number, flags: number, frames: number[]) { return Uint8Array.from([73,68,51,version,0,flags,...sync(frames.length),...frames,...(version === 4 && flags & 16 ? [51,68,73,4,0,0,0,0,0,0] : [])]); }
function frame(version: number, id: string, data: number[], flags = 0) {
  return [...new TextEncoder().encode(id), ...(version === 2 ? [data.length >>> 16, data.length >>> 8 & 255, data.length & 255] : version === 4 ? sync(data.length) : [0,0,data.length >>> 8,data.length & 255]), ...(version === 2 ? [] : [flags >>> 8, flags & 255]), ...data];
}
for (const version of [2, 3, 4]) it(`preserves v${version} prototype-named custom tags and duplicate replacement`, async () => {
  const keys = ["__proto__", "constructor", "toString"];
  const frames = ["Original", "Replacement"].flatMap(value => keys.flatMap(key =>
    frame(version, version === 2 ? "TXX" : "TXXX", [3, ...new TextEncoder().encode(key), 0, ...new TextEncoder().encode(value)])));
  const bytes = fixture(version, 0, frames);
  const expected = Object.fromEntries(keys.map(key => [key, "Replacement"]));
  for (const tags of [parseId3(bytes).tags, (await probeId3Source(source(bytes))).tags]) {
    expect(tags).toEqual(expected);
    expect(Object.keys(tags)).toEqual(keys);
    expect(Object.getPrototypeOf(tags)).toBe(Object.prototype);
  }
  const entries: [string, string][] = [];
  await probeId3Source(source(bytes), { onTag: async span => {
    let value = "";
    for await (const part of readId3Text(source(bytes), span)) value += part;
    entries.push([span.key, value]);
  } });
  expect(Object.fromEntries(entries)).toEqual(expected);
  expect(entries).toHaveLength(6);
  if (version !== 2) {
    const chapter = fixture(version, 0, frame(version, "CHAP", [99, 0, ...new Array<number>(16).fill(0), ...frames]));
    expect(parseId3(chapter).chapters[0]?.tags).toEqual(expected);
  }
});
async function compare(bytes: Uint8Array) {
  const input = source(bytes), spans: Id3TextSpan[] = [];
  const result = await probeId3Source(input, { onTag: async span => { spans.push(span); } });
  const tags: Record<string,string> = {};
  for (const span of spans) { let value = ""; for await (const part of readId3Text(input, span)) value += part; tags[span.key] = value.split("\0", 1)[0]!; }
  const expected = parseId3(bytes);
  expect({ ...result, tags }).toEqual({ size: expected.size, version: expected.version, tags: expected.tags });
  expect(await probeId3Source(input)).toEqual({ size: expected.size, version: expected.version, tags: expected.tags });
}
it("streams long text spans and skips image payload models", async () => {
  await compare(encodeId3({ title: "  é😀".repeat(10000) + "  ", comment: "note", TZZZ: "unknown" }, [], [{ type: 3, mime: "image/png", description: "picture", data: new Uint8Array(100000) }]));
});
for (const version of [2,3,4]) for (const encoding of [0,1,2,3]) it(`preserves v${version} encoding ${encoding} and duplicate replacement`, async () => {
  const text = encoding === 1 ? [255,254,65,0,66,0,0,0,67,0] : encoding === 2 ? [0,65,0,66,0,0,0,67] : [65,66,0,67];
  await compare(fixture(version,0,[...frame(version,version === 2 ? "TT2" : "TIT2",[3,88]),...frame(version,version === 2 ? "TT2" : "TIT2",[encoding,...text])]));
});
for (const version of [3,4]) it(`preserves version ${version} unsynchronization and prefixes`, async () => {
  const logical = frame(version,"TIT2",version === 3 ? [7,0,65,255,66] : [7,0,65,255,0,66],version === 3 ? 32 : 66);
  const data = version === 3 ? logical.flatMap(v=>v === 255 ? [255,0] : [v]) : logical;
  await compare(fixture(version,version === 3 ? 128 : 0,data));
});
it("handles global unsynchronization across read boundaries", async () => {
  const data = [0,...Array.from({length:20000},(_,i)=>i % 100 === 0 ? 255 : 65)];
  const logical = frame(3,"TIT2",data), physical = logical.flatMap(v=>v === 255 ? [255,0] : [v]);
  await compare(fixture(3,128,physical));
});
it("validates comments, pictures, footer and extended headers without exposing picture bytes", async () => {
  await compare(fixture(4,80,[...sync(6),0,0,...frame(4,"COMM",[3,101,110,103,100,0,97]),...frame(4,"APIC",[3,105,109,97,103,101,47,112,110,103,0,3,100,0,1,2,3])]));
});
it("preserves errors for invalid encodings, truncated frames and malformed pictures", async () => {
  const invalid = [fixture(4,0,frame(4,"TIT2",[9,65])),fixture(4,0,frame(4,"COMM",[3,101,110,103,65])),fixture(4,0,frame(4,"APIC",[3,65])),fixture(3,64,[0,0,0,1,0])];
  for (const bytes of invalid) { let message = ""; try { parseId3(bytes); } catch (error) { message = (error as Error).message; } expect(message).not.toBe(""); await expect(probeId3Source(source(bytes))).rejects.toThrow(message); }
});
it("propagates source/callback failures and cancellation without closing caller sources", async () => {
  const bytes = encodeId3({title:"value"});
  await expect(probeId3Source({size:bytes.length,async read(){throw new Error("source failure");}})).rejects.toThrow("source failure");
  await expect(probeId3Source(source(bytes),{onTag:async()=>{throw new Error("callback failure");}})).rejects.toThrow("callback failure");
  const controller = new AbortController();
  await expect(probeId3Source({size:bytes.length,async read(offset,length){controller.abort(new Error("cancelled read"));return bytes.slice(offset,offset+length);}},{signal:controller.signal})).rejects.toThrow("cancelled read");
});
it("matches rejection for truncated and transformed ID3 frame variations", async () => {
  for (const version of [2,3,4]) for (const flags of [0,32,64,128,192]) for (const frameFlags of [0,1,2,4,8,32,64,128]) {
    const bytes = fixture(version,flags,frame(version,version === 2 ? "TT2" : "TIT2",[3,65,0,32],frameFlags));
    let expected: ReturnType<typeof parseId3> | undefined, message: string | undefined;
    try { expected = parseId3(bytes); } catch(error) { message = (error as Error).message; }
    if (expected) expect(await probeId3Source(source(bytes))).toEqual({size:expected.size,version:expected.version,tags:expected.tags});
    else await expect(probeId3Source(source(bytes))).rejects.toThrow(message);
  }
  const valid = encodeId3({title:"value"});
  for (let length = 0; length < valid.length; length++) await expect(probeId3Source(source(valid.slice(0,length)))).rejects.toThrow();
});
it("rechecks cancellation after checkpoints and rejects short source reads", async () => {
  const bytes = encodeId3({title:"value"}), controller = new AbortController();
  await expect(probeId3Source(source(bytes),{signal:controller.signal,checkpoint:async()=>{controller.abort(new Error("checkpoint cancellation"));}})).rejects.toThrow("checkpoint cancellation");
  await expect(probeId3Source({size:bytes.length,async read(){return new Uint8Array();}})).rejects.toThrow("Truncated or invalid audio structure");
});
it("replays unsynchronized spans across cache edges and trailing FF00", async () => {
  for (const length of [16362,16363,16372,16373]) {
    const logical = frame(3,"TIT2",[0,...new Array<number>(length).fill(65),255,66,255]);
    await compare(fixture(3,128,logical.flatMap(value=>value===255?[255,0]:[value])));
  }
});
it("keeps replay cancellation and read failures observable after a successful scan", async () => {
  const bytes = encodeId3({title:"é😀".repeat(10000)}), spans: Id3TextSpan[] = [];
  await probeId3Source(source(bytes),{onTag:async span=>{spans.push(span);}});
  const controller=new AbortController(), iterator=readId3Text(source(bytes),spans[0]!,{signal:controller.signal});
  await iterator.next(); controller.abort(new Error("replay cancelled"));
  await expect(iterator.next()).rejects.toThrow("replay cancelled");
  const failed=readId3Text({size:bytes.length,async read(){throw new Error("replay read failed");}},spans[0]!);
  await expect(failed.next()).rejects.toThrow("replay read failed");
});

it("reads user text descriptions as tag names in all ID3 versions and encodings", async () => {
  for (const version of [2, 3, 4]) {
    for (const encoding of [0, 1, 2, 3]) {
      const text = (value: string) => encoding === 1
        ? [255, 254, ...Array.from(value).flatMap(char => [char.charCodeAt(0), 0])]
        : encoding === 2 ? Array.from(value).flatMap(char => [0, char.charCodeAt(0)])
          : Array.from(new TextEncoder().encode(value));
      const data = [encoding, ...text("comment"), ...(encoding === 1 || encoding === 2 ? [0, 0] : [0]), ...text("Draft")];
      const bytes = fixture(version, 0, frame(version, version === 2 ? "TXX" : "TXXX", data));
      expect(parseId3(bytes).tags).toEqual({ comment: "Draft" });
      await compare(bytes);
      expect(parseId3(encodeId3({ comment: "Review", custom: "Value" }, parseId3(bytes).nodes)).tags)
        .toEqual({ comment: "Review", custom: "Value" });
      expect(parseId3(encodeId3({}, parseId3(bytes).nodes)).tags).toEqual({});
    }
  }
});

for (const version of [2, 3, 4]) it(`indexes v${version} text spans without reading their payloads`, async () => {
  const bytes = fixture(version, 0, [
    ...frame(version, version === 2 ? "TT2" : "TIT2", [3, ...new Array<number>(32768).fill(120)]),
    ...frame(version, version === 2 ? "TP1" : "TPE1", [3, 65])
  ]);
  const start = version === 2 ? 17 : 21, end = start + 32768;
  let overlap = 0;
  const input = { size: bytes.length, async read(offset: number, length: number) {
    overlap += Math.max(0, Math.min(end, offset + length) - Math.max(start, offset));
    return bytes.slice(offset, offset + length);
  } };
  const spans: Id3TextSpan[] = [];
  await probeId3Source(input, { onTag: async span => { spans.push(span); } });
  expect(spans.map(span => span.key)).toEqual(["title", "artist"]);
  expect(overlap).toBe(0);
  let title = "";
  for await (const part of readId3Text(input, spans[0]!)) title += part;
  expect(title).toBe("x".repeat(32768));
  expect(overlap).toBe(32768);
});

for (const version of [2, 3, 4]) for (const unsynchronized of [false, true]) it(`replays bounded ID3v${version} pictures, unsynchronized=${unsynchronized}`, async () => {
  const payload = [0, ...(version === 2 ? [74,80,71] : [...new TextEncoder().encode("image/jpeg"), 0]), 3, 70,114,111,110,116,0,255,216,255,217];
  const physical = (bytes: number[]) => bytes.flatMap(byte => byte === 255 ? [255, 0] : [byte]);
  const frames = [
    ...frame(version, version === 2 ? "TT2" : "TIT2", [0,65]),
    ...frame(version, version === 2 ? "PIC" : "APIC", version === 4 && unsynchronized ? physical(payload) : payload)
  ];
  const bytes = fixture(version, unsynchronized ? 128 : 0, unsynchronized && version < 4 ? physical(frames) : frames);
  const pictures = [];
  await probeId3Source(source(bytes), { onPicture: async span => {
    const bounded = { size: bytes.length, async read(offset: number, length: number) {
      expect(offset).toBeGreaterThanOrEqual(span.offset);
      expect(offset + length).toBeLessThanOrEqual(span.offset + span.length);
      return bytes.slice(offset, offset + length);
    } };
    pictures.push(await readId3Picture(bounded, span));
  } });
  expect(pictures).toEqual(parseId3(bytes).pictures);
});
