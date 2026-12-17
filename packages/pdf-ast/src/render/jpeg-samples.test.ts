import { expect, it } from "vitest";
import { cosDict, cosName, cosStream, decodeStreamObject, encodeJpegSteps, encodeJpegChunks, PdfMemoryBudget } from "../index.js";

it.each(["gray", "rgb", "cmyk"] as const)("encodes raw %s PDF samples without converting their colors", async colorSpace => {
  const components = colorSpace === "gray" ? 1 : colorSpace === "rgb" ? 3 : 4;
  const data = Uint8Array.from({ length: 64 * components }, (_, i) => [40, 90, 160, 210][i % components]!);
  const steps = encodeJpegSteps({ width: 8, height: 8, data }, 100, colorSpace, 72, 72, false, false, true);
  let next = steps.next(); while (!next.done) next = steps.next();
  const memoryBudget = new PdfMemoryBudget(1024 * 1024);
  async function* input() { for (let at = 0; at < data.length; at += 7) yield data.subarray(at, at + 7); }
  const chunks: Uint8Array[] = [];
  for await (const chunk of encodeJpegChunks(8, 8, input(), { colorSpace, quality: 100, inputSamples: true, memoryBudget })) chunks.push(chunk);
  const streamed = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0)); let offset = 0;
  for (const chunk of chunks) { streamed.set(chunk, offset); offset += chunk.length; }
  expect(streamed).toEqual(next.value); expect(memoryBudget.liveBytes).toBe(0);
  const decoded = decodeStreamObject(cosStream(next.value, { dict: cosDict({ Filter: cosName("DCTDecode") }) }), Infinity, undefined, false, undefined, true);
  expect(decoded.length).toBe(data.length);
  for (let i = 0; i < data.length; i++) expect(Math.abs(decoded[i]! - data[i]!)).toBeLessThanOrEqual(2);
});
