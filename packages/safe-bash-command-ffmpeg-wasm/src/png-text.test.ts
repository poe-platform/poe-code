import assert from "node:assert/strict";
import { before, test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand, preloadFfmpegWasm } from "./index.js";

before(() => preloadFfmpegWasm(new URL("../dist/runtime/", import.meta.url)));

// First four fixtures: recorded FFprobe 7.0.2 results, confirmed with WASM 5.1.4.
// The final fixture also exercises a Latin-1 keyword and high-byte value.
// Ordinary PNG tEXt stores Latin-1; the last duplicate keyword wins.
const cases = [
  {
    name: "plain",
    hex: "89504e470d0a1a0a0000000d49484452000000020000000108020000007b40e8dd0000000f49444154789c63f8cfc0c0f09f010007ff01ff017f89a70000000049454e44ae426082",
    tags: null
  },
  {
    name: "title",
    hex: "89504e470d0a1a0a0000000d49484452000000020000000108020000007b40e8dd00000009744558745469746c65004d6170625ed4740000000f49444154789c63f8cfc0c0f09f010007ff01ff017f89a70000000049454e44ae426082",
    tags: { Title: "Map" }
  },
  {
    name: "two",
    hex: "89504e470d0a1a0a0000000d49484452000000020000000108020000007b40e8dd00000009744558745469746c65004d6170625ed4740000000b74455874417574686f720052656ee9756f98d60000000f49444154789c63f8cfc0c0f09f010007ff01ff017f89a70000000049454e44ae426082",
    tags: { Title: "Map", Author: "René" }
  },
  {
    name: "repeat",
    hex: "89504e470d0a1a0a0000000d49484452000000020000000108020000007b40e8dd00000009744558745469746c65004d6170625ed4740000000b744558745469746c650043686172741e894c630000000f49444154789c63f8cfc0c0f09f010007ff01ff017f89a70000000049454e44ae426082",
    tags: { Title: "Chart" }
  },
  {
    name: "Latin-1 keyword and value",
    hex: "89504e470d0a1a0a0000000d49484452000000020000000108020000007b40e8dd0000000b744558744372e9617465757200a9ff3f3343a900000009744558745469746c65004d6170625ed4740000000f49444154789c63f8cfc0c0f09f010007ff01ff017f89a70000000049454e44ae426082",
    tags: { "Créateur": "©ÿ", Title: "Map" }
  }
];

for (const fixture of cases) {
  test(`ffprobe reads PNG ${fixture.name} frame tags`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in.png", Buffer.from(fixture.hex, "hex"));
      for (const selection of [":frame_tags", ":frame_tags=Title,gamma", ""]) {
        const tags = selection === ":frame_tags=Title,gamma" && fixture.tags
          ? { Title: fixture.tags.Title } : fixture.tags;
        const chunks: Uint8Array[] = [];
        let diagnostic = "";
        const result = await createFfprobeCommand().execute({
          command: "ffprobe", args: ["-v", "error", "-show_entries", `frame=width,height${selection}`, "-of", "json", "/in.png"],
          cwd: "/", env: {}, fs, signal: AbortSignal.timeout(10000),
          stdin: (async function* () {})(),
          stdout: { async write(chunk) { chunks.push(chunk.slice()); } },
          stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
        });
        assert.equal(result.exitCode, 0, diagnostic);
        assert.equal(diagnostic, "");
        assert.deepEqual(JSON.parse(Buffer.concat(chunks).toString()), {
          frames: [{ width: 2, height: 1, ...(selection && tags ? { tags } : {}) }]
        });
      }
    } finally { await fs.destroy(); }
  });
}
