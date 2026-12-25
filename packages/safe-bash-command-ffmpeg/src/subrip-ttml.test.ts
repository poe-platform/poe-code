import { executeWithVolume } from "./test-filesystem.test.js";
import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { parseXml } from "@poe-code/xml-ast";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";

// Native FFmpeg 6.1.1 and FFmpeg 8.0.1 WASM render the first cue as
// Bold<br/>Next. SubRip entities remain literal text, unlike WebVTT entities.
const cues = [
  ["<b>Bold</b>\n<i>Next</i>", ["Bold", "Next"]],
  ["<B>bold <I>italic <U>underlined</U></I></B>", ["bold italic underlined"]],
  ["<b><i>nested</b> <u>unclosed", ["nested unclosed"]],
  ["<b>café & tea</b> &lt;i&gt;literal&lt;/i&gt; &amp;", ["café & tea &lt;i&gt;literal&lt;/i&gt; &amp;"]],
  ["plain <00:01.000> & text", ["plain <00:01.000> & text"]]
] as const;

for (const sync of [false, true]) {
  it(`${sync ? "sync" : "async"} removes SubRip emphasis from TTML visible text`, async () => {
    const volume = Volume.fromJSON({
      "/in.srt": cues.map(([text], index) =>
        `${index + 1}\n00:00:01,000 --> 00:00:02,000\n${text}\n\n`).join("")
    });
    const args = ["-v", "error", "-f", "srt", "-i", "/in.srt", "-f", "ttml", sync ? "/out.ttml" : "pipe:1"];
    let output = "";
    if (sync) {
      assert.equal(evalSyncFfmpeg(args, undefined,
        path => volume.existsSync(path) ? volume.readFileSync(path) as Buffer : undefined,
        (path, bytes) => { volume.writeFileSync(path, bytes); return true; }), "");
      output = volume.readFileSync("/out.ttml", "utf8").toString();
    } else {
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand(), {
        args, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(),
        stdout: { async write(bytes: Uint8Array) { output += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      } as never, volume);
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
    }
    const paragraphs = parseXml(output).children.find(node => node.localName === "body")!
      .children.find(node => node.localName === "div")!.children;
    assert.equal(paragraphs.length, cues.length);
    for (const [index, paragraph] of paragraphs.entries()) {
      assert.equal(paragraph.attributes.find(attribute => attribute.localName === "begin")!.value, "00:00:01.000");
      assert.equal(paragraph.attributes.find(attribute => attribute.localName === "end")!.value, "00:00:02.000");
      const span = paragraph.children[0]!;
      const [text, pieces] = cues[index]!;
      assert.deepEqual(span.content.filter(node => node.kind === "text").map(node => node.text), pieces, text);
      assert.deepEqual(span.children.map(node => node.localName), pieces.length === 2 ? ["br"] : [], text);
    }
  });
}
