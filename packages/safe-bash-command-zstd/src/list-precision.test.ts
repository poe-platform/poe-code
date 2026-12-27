import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { chunks, run } from "./helpers.js";

// Frames and exact output recorded with native zstd 1.5.5. Precision selection
// matches UTIL_makeHumanReadableSize in zstd 1.5.7, including rounding below 10.
const header = "Frames  Skips  Compressed  Uncompressed  Ratio  Check  Filename\n";
const cases = [
  {
    size: 1024,
    frame: "KLUv/WQAA00AABB4eAEA+yuABeMO8oU=",
    ordinary: "     1      0      23   B     1.000 KiB  44.522  XXH64  input.zst\n",
    verbose: "input.zst \n# Zstandard Frames: 1\nDictID: 0\nWindow Size: 1.000 KiB (1024 B)\nCompressed Size: 23 B (23 B)\nDecompressed Size: 1.000 KiB (1024 B)\nRatio: 44.5217\nCheck: XXH64 85f20ee3\n\n",
  },
  {
    size: 1025,
    frame: "KLUv/WQBA00AABB4eAEA/CuABfaIcuM=",
    ordinary: "     1      0      23   B      1.00 KiB  44.565  XXH64  input.zst\n",
    verbose: "input.zst \n# Zstandard Frames: 1\nDictID: 0\nWindow Size: 1.00 KiB (1025 B)\nCompressed Size: 23 B (23 B)\nDecompressed Size: 1.00 KiB (1025 B)\nRatio: 44.5652\nCheck: XXH64 e37288f6\n\n",
  },
  {
    size: 1536,
    frame: "KLUv/WQABU0AABB4eAEA+/0AC8N5/5k=",
    ordinary: "     1      0      23   B      1.50 KiB  66.783  XXH64  input.zst\n",
    verbose: "input.zst \n# Zstandard Frames: 1\nDictID: 0\nWindow Size: 1.50 KiB (1536 B)\nCompressed Size: 23 B (23 B)\nDecompressed Size: 1.50 KiB (1536 B)\nRatio: 66.7826\nCheck: XXH64 99ff79c3\n\n",
  },
  {
    size: 10239,
    frame: "KLUv/WT/Jk0AABB4eAEA+ocHWNmJ0OE=",
    ordinary: "     1      0      23   B     10.00 KiB  445.174  XXH64  input.zst\n",
    verbose: "input.zst \n# Zstandard Frames: 1\nDictID: 0\nWindow Size: 10.00 KiB (10239 B)\nCompressed Size: 23 B (23 B)\nDecompressed Size: 10.00 KiB (10239 B)\nRatio: 445.1739\nCheck: XXH64 e1d089d9\n\n",
  },
  {
    size: 10240,
    frame: "KLUv/WQAJ00AABB4eAEA+4cHWGboDVQ=",
    ordinary: "     1      0      23   B      10.0 KiB  445.217  XXH64  input.zst\n",
    verbose: "input.zst \n# Zstandard Frames: 1\nDictID: 0\nWindow Size: 10.0 KiB (10240 B)\nCompressed Size: 23 B (23 B)\nDecompressed Size: 10.0 KiB (10240 B)\nRatio: 445.2174\nCheck: XXH64 540de866\n\n",
  },
  {
    size: 102400,
    frame: "KLUv/aQAkAEAVQAAEHh4AQD7jznAAtEmENw=",
    ordinary: "     1      0      26   B       100 KiB  3938.462  XXH64  input.zst\n",
    verbose: "input.zst \n# Zstandard Frames: 1\nDictID: 0\nWindow Size: 100 KiB (102400 B)\nCompressed Size: 26 B (26 B)\nDecompressed Size: 100 KiB (102400 B)\nRatio: 3938.4615\nCheck: XXH64 dc1026d1\n\n",
  },
  {
    size: 1048576,
    frame: "KLUv/aQAABAAVAAAEHh4AQD7/znAAgIAEHgCABB4AgAQeAIAEHgCABB4AgAQeAMAEHj889rR",
    ordinary: "     1      0      54   B     1.000 MiB  19418.074  XXH64  input.zst\n",
    verbose: "input.zst \n# Zstandard Frames: 1\nDictID: 0\nWindow Size: 1.000 MiB (1048576 B)\nCompressed Size: 54 B (54 B)\nDecompressed Size: 1.000 MiB (1048576 B)\nRatio: 19418.0741\nCheck: XXH64 d1daf3fc\n\n",
  },
  {
    size: 1572864,
    frame: "KLUv/aQAABgAVAAAEHh4AQD7/znAAgIAEHgCABB4AgAQeAIAEHgCABB4AgAQeAIAEHgCABB4AgAQeAIAEHgDABB4CD1CTA==",
    ordinary: "     1      0      70   B      1.50 MiB  22469.486  XXH64  input.zst\n",
    verbose: "input.zst \n# Zstandard Frames: 1\nDictID: 0\nWindow Size: 1.50 MiB (1572864 B)\nCompressed Size: 70 B (70 B)\nDecompressed Size: 1.50 MiB (1572864 B)\nRatio: 22469.4857\nCheck: XXH64 4c423d08\n\n",
  },
];

for (const { size, frame, ordinary, verbose } of cases) {
  for (const [flag, expected] of [["-l", header + ordinary], ["-lv", verbose]] as const) {
    test(`zstd ${flag} matches native size precision for ${size} bytes`, async () => {
      const fs = createMemoryFuseFileSystem();
      const bytes = Buffer.from(frame, "base64");
      try {
        await writeFuseFile(fs, "/input.zst", bytes);
        const result = await run("zstd", [flag, "input.zst"], chunks(), { fs });
        assert.equal(result.exitCode, 0, result.stderr);
        if (flag === "-l") assert.equal(result.stderr, "");
        assert.equal(result.stdout.toString(), expected);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/input.zst")), bytes);
      } finally {
        await fs.destroy();
      }
    });
  }
}
