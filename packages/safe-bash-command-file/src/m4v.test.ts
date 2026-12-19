import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { run } from "./helpers.js";

// Tiny ftyp boxes; MIME types follow FILE5_45 magic/Magdir/animation.
for (const [brand, mime] of [["M4V ", "video/x-m4v"], ["isom", "video/mp4"]] as const) {
  for (const input of ["/sample", "-"]) {
    test(`file reports ${brand} MIME and binary encoding from ${input}`, async () => {
      const bytes = Buffer.from("000000186674797069736f6d0000000069736f6d6d703432", "hex");
      bytes.write(brand, 8);
      const original = Buffer.from(bytes);
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/sample", bytes);
      for (const [flags, expected] of [
        [["--mime-type"], mime],
        [["-i"], `${mime}; charset=binary`],
        [["--mime-encoding"], "binary"],
      ] as const) {
        const result = await run(["-b", ...flags, input], {}, { fs, stdin: toByteSource(bytes) });
        assert.equal(result.exitCode, 0);
        assert.equal(result.stderr, "");
        assert.equal(result.stdout, expected + "\n");
      }
      assert.ok(original.equals(await readFuseFile(fs, "/sample")));
      assert.deepEqual(bytes, original);
    });
  }
}
