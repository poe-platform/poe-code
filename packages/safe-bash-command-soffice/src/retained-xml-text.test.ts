import assert from "node:assert/strict";
import {it} from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {retainXmlText} from "./retained-xml-text.js";

for (const [source, expected, trim] of [
  ["&#x26;#65; &amp;lt; &#38;#x41;", "&#65; &lt; &#x41;", true],
  ["a\r\nb\rc&#13;d", "a\nb\nc\rd", false],
  ["&#xfeff; visible &#32;", "visible", true],
  [" &#32;visible&#32; ", " visible ", "odf"],
  ["&#x1f642; &lt;&gt;&quot;&apos;&amp;", "🙂 <>\"'&", false],
  ["&#x" + "0".repeat(20000) + "41;", "A", true]
] as const) for (const chunkSize of [1, 16384]) it(`decodes retained XML once with ${chunkSize}-byte chunks: ${source.slice(0, 32)}`, async () => {
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal});
  try {
    const bytes = new TextEncoder().encode(source);
    const result = await retainXmlText(storage, (async function* () {
      for (let offset = 0; offset < bytes.length; offset += chunkSize) yield bytes.subarray(offset, offset + chunkSize);
    })(), signal, trim);
    assert.equal(new TextDecoder("utf-8", {ignoreBOM: true}).decode(await storage.read(result.position, result.size)), expected);
  } finally { await storage.close(); await fs.destroy(); }
});
