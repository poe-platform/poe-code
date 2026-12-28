import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createGhCommand } from "./index.js";
import { formatCommandOutput } from "./template.js";

// Recorded gh 2.67.0 outputs, with an explicit LF in each template.
for (const [word, expected] of [
  ["abcdef", ["a", "abc", "abcd", "abcdef"]],
  ["éclair", ["é", "écl", "écla", "éclair"]],
  ["界界界", [" ", "界 ", "界界", "界界界"]],
  ["😀😀😀", [" ", "😀 ", "😀😀", "😀😀😀"]],
  ["a\u0301bc", ["a\u0301", "a\u0301bc", "a\u0301bc", "a\u0301bc"]],
] as const) {
  for (const [index, width] of [1, 3, 4, 6].entries()) {
    test(`truncate ${JSON.stringify(word)} to ${width} display columns through gh api`, async () => {
      const fs = createMemoryFuseFileSystem();
      const command = createGhCommand({ http: async request => {
        assert.equal(request.method, "GET");
        assert.equal(new URL(request.url).pathname, "/probe");
        return { status: 200, headers: {}, body: new TextEncoder().encode(JSON.stringify({ word })) };
      } });
      let stdout = "", stderr = "";
      try {
        const result = await command.execute({ command: "gh", args: ["api", "probe", "--template", `{{truncate ${width} .word}}\n`],
          fs, cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: (async function* () {})(),
          stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stderr, "");
        assert.equal(stdout, expected[index] + "\n");
      } finally { await fs.destroy(); }
    });
  }
}

for (const [word, width, expected] of [
  ["abcdefgh", 5, "ab..."],
  ["界界界界", 6, "界... "],
  ["😀😀😀😀", 6, "😀... "],
  ["a\u0301bcdefgh", 6, "a\u0301bc..."],
  ["", 1, ""],
  ["abcdef", 0, ""],
] as const) {
  test(`truncate preserves gh ellipsis and output byte limits: ${JSON.stringify(word)}, width ${width}`, async () => {
    const options = { data: { word }, templateFlag: `{{truncate ${width} .word}}\n`, signal: new AbortController().signal };
    const maxOutputBytes = Buffer.byteLength(expected + "\n");
    assert.equal(await formatCommandOutput({ ...options, maxOutputBytes }), expected + "\n");
    await assert.rejects(formatCommandOutput({ ...options, maxOutputBytes: maxOutputBytes - 1 }), /output byte limit/);
  });
}

test("truncate yields to cancellation while measuring a long input", async () => {
  const controller = new AbortController();
  const word = "x".repeat(16000);
  const timer = setImmediate(() => controller.abort(new Error("cancel truncate")));
  try {
    await assert.rejects(formatCommandOutput({ data: { word }, templateFlag: "{{truncate 16000 .word}}\n", signal: controller.signal }), /cancel truncate/);
  } finally { clearImmediate(timer); }
});
