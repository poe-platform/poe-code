import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseFile, symlinkFusePath } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { createFindCommand } from "./index.js";

// Recorded GNU find 4.9/4.10 outputs: %f retains one trailing slash,
// while -name matches the component without it and other path fields stay intact.
for (const [root, name, basename, parent, padded] of [
  ["tree", "tree", "tree", ".", "[      tree][tree      ]"],
  ["tree/", "tree", "tree/", ".", "[     tree/][tree/     ]"],
  ["tree//", "tree", "tree/", ".", "[     tree/][tree/     ]"],
  ["tree///", "tree", "tree/", ".", "[     tree/][tree/     ]"],
  ["./tree//", "tree", "tree/", ".", "[     tree/][tree/     ]"],
  ["tree/sub", "sub", "sub", "tree", "[       sub][sub       ]"],
  ["tree/sub/", "sub", "sub/", "tree", "[      sub/][sub/      ]"],
  ["tree//sub//", "sub", "sub/", "tree/", "[      sub/][sub/      ]"],
  ["tree/sub/../", "..", "../", "tree/sub", "[       ../][../       ]"],
  ["rootlink", "rootlink", "rootlink", ".", "[    rootli][rootli    ]"],
  ["rootlink/", "rootlink", "rootlink/", ".", "[    rootli][rootli    ]"],
  ["rootlink//", "rootlink", "rootlink/", ".", "[    rootli][rootli    ]"],
] as const) {
  for (const [action, expression, expected] of [
    ["basename", ["-printf", "%f\\0"], basename],
    ["path fields", ["-printf", "%p|%P|%H|%h|%f\\0"], `${root}||${root}|${parent}|${basename}`],
    ["padding", ["-printf", "[%10.6f][%-10.6f]\\0"], padded],
    ["file", ["-fprintf", "selection", "%f\\0"], basename],
    ["name", ["-name", name, "-print0"], root],
  ] as const) {
    test(`find formatted root basename: ${root} ${action}`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      await mkdirFusePath(fs, "/tree/sub", { recursive: true });
      await symlinkFusePath(fs, "tree", "/rootlink");
      const chunks: Uint8Array[] = [];
      let stderr = "";
      const result = await createFindCommand().execute({
        command: "find", args: [root, "-maxdepth", "0", ...expression], cwd: "/", env: {}, fs,
        signal: new AbortController().signal, stdin: toByteSource(""),
        stdout: { async write(bytes) { chunks.push(bytes.slice()); } },
        stderr: { async write(bytes) { stderr += Buffer.from(bytes).toString(); } },
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      if (action === "file") {
        assert.equal(Buffer.concat(chunks).length, 0);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/selection")), Buffer.from(`${expected}\0`));
      } else assert.deepEqual(Buffer.concat(chunks), Buffer.from(`${expected}\0`));
    });
  }
}
