import { expect, it } from "vitest";
import { encodeId3, parseId3 } from "./id3.js";
import { probeId3Source, readId3Text } from "./id3-source.js";

// Recorded FFprobe 5.1.4: TEN (v2.2) and TENC (v2.3/v2.4) are encoded_by.
for (const hex of [
  "4944330200000000000d54454e000007004669656c6473",
  "4944330300000000001154454e43000000070000004669656c6473",
  "4944330400000000001154454e43000000070000034669656c6473"
]) it(`normalizes ID3v2.${Buffer.from(hex, "hex")[3]} encoded_by in resident and source metadata`, async () => {
  const bytes = Buffer.from(hex, "hex"), expected = { encoded_by: "Fields" };
  const source = { size: bytes.length, async read(offset: number, length: number) {
    expect(length).toBeLessThanOrEqual(16384);
    return bytes.subarray(offset, offset + length);
  } };
  expect(parseId3(bytes).tags).toEqual(expected);
  expect((await probeId3Source(source)).tags).toEqual(expected);
  const tags: Record<string, string> = {};
  await probeId3Source(source, { onTag: async span => {
    let value = "";
    for await (const part of readId3Text(source, span)) value += part;
    tags[span.key] = value;
  } });
  expect(tags).toEqual(expected);
});

it("writes encoded_by independently of encoder, disc, copyright and custom tags", () => {
  const tags = { encoded_by: "Fields", encoder: "Software", disc: "2/3", copyright: "Owner", custom: "kept" };
  for (const version of [3, 4] as const) {
    const parsed = parseId3(encodeId3(tags, [], [], version));
    expect(parsed.nodes.map(node => node.type)).toEqual(["TENC", "TSSE", "TPOS", "TCOP", "TXXX"]);
    expect(parsed.tags).toEqual(tags);
  }
});
