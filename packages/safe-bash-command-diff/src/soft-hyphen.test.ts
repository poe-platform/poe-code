import assert from "node:assert/strict";
import test from "node:test";
import { run } from "./helpers.test-support.js";

// Recorded GNU diffutils 3.12 C.UTF-8 results. U+00AD occupies one cell;
// the combining accent occupies none. Preserve both characters in output.
for (const route of ["indexed", "pattern", "buffered"]) {
  const options = { buffered: route === "buffered", env: { LC_ALL: "C.UTF-8" } };
  const args = ["-a", "--tabsize=3", "--label=left", "--label=right",
    ...(route === "indexed" ? [] : ["-I", "NEVER_MATCH"])];
  for (const [prefix, spaces] of [["\u00ad", "  "], ["soft-hyphen", " "], ["e\u0301", "  "]] as const) {
    for (const extra of ["", " "]) test(`tab comparison ${JSON.stringify(prefix)}, extra=${extra.length}, ${route}`, async () => {
      const left = `${prefix}\tX\n`, right = `${prefix}${spaces}${extra}X\n`;
      const result = await run("diff", [...args, "-E", "left", "right"], {
        ...options, files: { left, right },
      });
      try {
        assert.deepEqual([result.exitCode, result.stdout, result.stderr], extra
          ? [1, `1c1\n< ${left}---\n> ${right}`, ""] : [0, "", ""]);
      } finally { await result.fs.destroy(); }
    });

    for (const [format, flags, expected] of [
      ["normal", [], `1c1\n< ${prefix}${spaces}X\n---\n> ${prefix}Y\n`],
      ["unified", ["-U0"], `--- left\n+++ right\n@@ -1 +1 @@\n-${prefix}${spaces}X\n+${prefix}Y\n`],
      ["side", ["-y", "-W31"], prefix === "soft-hyphen"
        ? "soft-hyphen X  | soft-hyphenY\n" : `${prefix}  X           | ${prefix}Y\n`],
    ] as const) test(`tab rendering ${JSON.stringify(prefix)}, ${format}, ${route}`, async () => {
      const chunks: Uint8Array[] = [];
      const result = await run("diff", [...args, "-t", ...flags, "left", "right"], {
        ...options, files: { left: `${prefix}\tX\n`, right: `${prefix}Y\n` },
        stdout: { async write(bytes) { chunks.push(bytes.slice()); } },
      });
      try {
        assert.deepEqual([result.exitCode, result.stderr], [1, ""]);
        assert.deepEqual(Buffer.concat(chunks), Buffer.from(expected));
      } finally { await result.fs.destroy(); }
    });
  }

  test(`side output clips after a soft hyphen and tab, ${route}`, async () => {
    const result = await run("diff", [...args, "--tabsize=8", "-y", "-t", "-W31", "left", "right"], {
      ...options, files: { left: "soft\u00adhyphen\tX\n", right: "soft\u00adhyphenY\n" },
    });
    try {
      assert.deepEqual([result.exitCode, result.stdout, result.stderr],
        [1, "soft\u00adhyphen    | soft\u00adhyphenY\n", ""]);
    } finally { await result.fs.destroy(); }
  });
}
