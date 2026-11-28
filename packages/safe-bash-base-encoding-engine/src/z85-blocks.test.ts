import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts";
import { createBaseCommand } from "./base.js";

for (const size of [4, 5, 30719, 30720, 30721, 30724, 61439, 61440, 61441]) {
  test(`Z85 validates the final GNU input block before emitting it (${size} bytes)`, async () => {
    for (const wrap of [0, 1, 76]) {
      for (const chunkSize of size < 10 ? [1, 4, 8] : [8191, 65536]) {
        const bytes = new Uint8Array(size).fill(97);
        let stdout = "", stderr = "";
        const result = await createBaseCommand("basenc", Infinity).execute({
          command: "basenc", ...createCommandArguments(["--z85", `-w${wrap}`]),
          cwd: "/", env: {}, fs: createMemoryFileSystem(), signal: new AbortController().signal,
          stdin: (async function* () {
            for (let offset = 0; offset < size; offset += chunkSize) yield bytes.subarray(offset, offset + chunkSize);
          })(),
          stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
          stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
        });
        const valid = size % 4 === 0;
        const encodedBytes = valid ? size : Math.floor(size / 30720) * 30720;
        const encoded = "vprOM".repeat(encodedBytes / 4);
        const lines: string[] = [];
        if (wrap) for (let offset = 0; offset < encoded.length; offset += wrap) lines.push(encoded.slice(offset, offset + wrap));
        const expected = wrap ? lines.join("\n") + (valid && encoded ? "\n" : "") : encoded;
        assert.equal(result.exitCode, valid ? 0 : 1);
        assert.equal(stdout, expected, `wrap=${wrap}, chunkSize=${chunkSize}`);
        assert.equal(stderr, valid ? "" : "basenc: invalid input (length must be multiple of 4 characters)\n");
      }
    }
  });
}
