import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts/io";
import { runWkhtmltopdf } from "./index.js";

for (const content of [
  '<img src="logo.png">',
  '<img src="https://example.com/logo.png">',
  '<img src="data:image/jpeg;base64,AAAA">',
  '<img src="data:image/gif;base64,AAAA">',
  '<img src="data:image/png;base64,AAAA">',
  '<svg><path d="M0 0L10 10"/></svg>',
  '<svg><circle r="10"/></svg>',
  '<svg><g transform="translate(10)"><rect width="10" height="10"/></g></svg>',
  '<svg><rect width="10" height="10" fill="red"/></svg>',
  '<svg viewBox="0 0 10 10"><rect width="10" height="10"/></svg>',
  '<svg><text><tspan>Hello</tspan></text></svg>',
]) {
  test(`unsupported image fails atomically: ${content}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const original = new TextEncoder().encode("Original PDF");
    await writeFuseFile(fs, "/out.pdf", original);
    const stderr: Uint8Array[] = [];
    const result = await runWkhtmltopdf({
      args: ["-", "/out.pdf"], fs, cwd: "/", signal: new AbortController().signal,
      stdin: toByteSource(`Before${content}After`),
      stdout: { async write() {} }, stderr: { async write(bytes) { stderr.push(bytes); } },
    });
    assert.equal(result.exitCode, 1);
    assert.match(Buffer.concat(stderr).toString(), /UNSUPPORTED_CAPABILITY/);
    assert.deepEqual(await readFuseFile(fs, "/out.pdf"), original);
  });
}
