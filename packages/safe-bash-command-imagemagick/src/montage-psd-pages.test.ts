import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runMontageCliSync } from "./index.js";

for (const tile of [1, 3])
for (const adjoin of [[], ["-adjoin"], ["+adjoin"]])
for (const output of ["/sheet.psd", "psd:-", "/sheet-%d.psd"])
it(`writes montage PSD pages to ${output} via sync, tile=${tile}, ${adjoin}`, async () => {

  const files = new Map<string, Uint8Array>();
  const args = ["-size", "1x1", "xc:red", "xc:blue", "xc:lime", "-geometry", "+0+0", "-tile", `${tile}x1`, "-depth", "8", ...adjoin, output];
  const chunks: Uint8Array[] = [];
  {
    const result = runMontageCliSync(args, files);
    expect(result).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
    if (result.stdoutBytes) chunks.push(result.stdoutBytes);
  }

  const names = [...files.keys()];
  const pageCount = Math.ceil(3 / tile);
  const separate = output.includes("%d") || adjoin.includes("+adjoin");
  const expectedNames = output === "psd:-" ? [] : separate && (pageCount > 1 || output.includes("%d"))
    ? Array.from({ length: pageCount }, (_, index) => `/sheet-${index}.psd`) : [output];
  expect(names.sort()).toEqual(expectedNames);
  const encoded = output === "psd:-" ? [Buffer.concat(chunks)]
    : await Promise.all(expectedNames.map(name => files.get(name)!));
  if (output !== "psd:-") expect(chunks).toHaveLength(0);
  let pageIndex = 0;
  for (const bytes of encoded) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let start = 0;
    while (start < bytes.length) {
      expect(Buffer.from(bytes.subarray(start, start + 6)).toString("hex")).toBe("384250530001");
      expect(view.getUint16(start + 22)).toBe(8);
      let offset = start + 30 + view.getUint32(start + 26);
      offset += 4 + view.getUint32(offset);
      const layers = view.getInt16(offset + 8);
      expect(layers).toBe(separate || pageCount === 1 ? 1 : pageCount - 1);
      offset += 4 + view.getUint32(offset);
      expect(view.getUint16(offset)).toBe(0);
      const end = offset + 2 + tile * 3;
      const document = bytes.subarray(start, end);
      for (let page = 0; page <= layers; page++) {
        const image = decodeImage(document, { page });
        expect([image.width, image.height]).toEqual([tile, 1]);
        const sourcePage = separate || pageCount === 1 ? pageIndex : page;
        for (let x = 0; x < tile; x++) {
          expect([...image.data.subarray(x * 4, x * 4 + 4)]).toEqual(
            [[255, 0, 0, 255], [0, 0, 255, 255], [0, 255, 0, 255]][sourcePage * tile + x]
          );
        }
      }
      pageIndex += separate ? 1 : pageCount;
      start = end;
      if (!separate) expect(start).toBe(bytes.length);
    }
  }
  expect(pageIndex).toBe(pageCount);
});
