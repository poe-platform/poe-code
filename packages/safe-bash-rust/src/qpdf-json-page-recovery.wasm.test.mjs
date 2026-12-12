import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test from "node:test";
import {readFuseFile} from "@poe-code/safe-fs/runtime-core";
import {createRustWasmBash} from "./index.js";

const {cases} = JSON.parse(readFileSync(new URL("../tests/fixtures/qpdf-json-page-recovery.json", import.meta.url), "utf8"));

for (const [name, expected] of Object.entries(cases)) {
  test(`qpdf JSON pages recover content streams and preserve lazy page counts: ${name}`, async () => {
    const bytes = Buffer.from(expected.pdf, "base64");
    const bash = await createRustWasmBash({forceNative: true, cwd: "/", files: {"/in.pdf": bytes}});
    try {
      assert.equal(bash._companion, null);
      const stream = await bash.exec("qpdf in.pdf --show-object=4");
      assert.equal(stream.exitCode, expected.status);
      assert.equal(stream.stderr.length === 0, expected.status === 0);
      for (const zero of [false, true]) for (const suppress of [false, true]) {
        const flags = `${zero ? "--warning-exit-0" : ""} ${suppress ? "--no-warn" : ""}`;
        const result = await bash.exec(`qpdf in.pdf --json --json-key=pages ${flags}`);
        assert.deepEqual([result.exitCode, Buffer.from(result.stdoutBytes), result.stderr],
          [zero ? 0 : expected.status, Buffer.from(expected.stdout), suppress ? "" : stream.stderr], flags);
        const count = await bash.exec(`qpdf in.pdf --show-npages ${flags}`);
        assert.deepEqual([count.exitCode, count.stdout, count.stderr], [0, "1\n", ""]);
      }
      assert.deepEqual(await readFuseFile(bash.fs, "/in.pdf"), new Uint8Array(bytes));
    } finally { await bash.dispose(); }
  });
}
