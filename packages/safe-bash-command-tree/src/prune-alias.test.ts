import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { mkdirFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createTreeCommand } from "./index.js";

// Recorded Tree 2.2.1 outputs; no native executable is needed.
const cases = [
  [
    [],
    "r\n|-- alias -> ../outside\n|-- match.ts -> ../outside\n`-- plain.ts\n\n3 directories, 1 file\n",
    [{"type":"directory","name":"r","contents":[{"type":"link","name":"alias","target":"../outside"},{"type":"link","name":"match.ts","target":"../outside"},{"type":"file","name":"plain.ts"}]},{"type":"report","directories":3,"files":1}],
  ],
  [
    ["-P", "*.ts"],
    "r\n|-- match.ts -> ../outside\n`-- plain.ts\n\n2 directories, 1 file\n",
    [{"type":"directory","name":"r","contents":[{"type":"link","name":"match.ts","target":"../outside"},{"type":"file","name":"plain.ts"}]},{"type":"report","directories":2,"files":1}],
  ],
  [
    ["-I", "*.ts"],
    "r\n`-- alias -> ../outside\n\n2 directories, 0 files\n",
    [{"type":"directory","name":"r","contents":[{"type":"link","name":"alias","target":"../outside"}]},{"type":"report","directories":2,"files":0}],
  ],
  [
    ["-l"],
    "r\n|-- alias -> ../outside\n|   |-- empty\n|   |-- one.ts\n|   `-- two.js\n|-- match.ts -> ../outside  [recursive, not followed]\n`-- plain.ts\n\n4 directories, 3 files\n",
    [{"type":"directory","name":"r","contents":[{"type":"link","name":"alias","target":"../outside","contents":[{"type":"directory","name":"empty"},{"type":"file","name":"one.ts"},{"type":"file","name":"two.js"}]},{"type":"link","name":"match.ts","target":"../outside","contents":[{"error": "recursive, not followed"}]},{"type":"file","name":"plain.ts"}]},{"type":"report","directories":4,"files":3}],
  ],
  [
    ["-l", "-P", "*.ts"],
    "r\n|-- alias -> ../outside\n|   |-- empty\n|   `-- one.ts\n|-- match.ts -> ../outside  [recursive, not followed]\n`-- plain.ts\n\n4 directories, 2 files\n",
    [{"type":"directory","name":"r","contents":[{"type":"link","name":"alias","target":"../outside","contents":[{"type":"directory","name":"empty"},{"type":"file","name":"one.ts"}]},{"type":"link","name":"match.ts","target":"../outside","contents":[{"error": "recursive, not followed"}]},{"type":"file","name":"plain.ts"}]},{"type":"report","directories":4,"files":2}],
  ],
  [
    ["-l", "-I", "*.ts"],
    "r\n`-- alias -> ../outside\n    |-- empty\n    `-- two.js\n\n3 directories, 1 file\n",
    [{"type":"directory","name":"r","contents":[{"type":"link","name":"alias","target":"../outside","contents":[{"type":"directory","name":"empty"},{"type":"file","name":"two.js"}]}]},{"type":"report","directories":3,"files":1}],
  ],
  [
    ["-l", "--prune"],
    "r\n|-- alias -> ../outside\n|   |-- one.ts\n|   `-- two.js\n`-- plain.ts\n\n2 directories, 3 files\n",
    [{"type":"directory","name":"r","contents":[{"type":"link","name":"alias","target":"../outside","contents":[{"type":"file","name":"one.ts"},{"type":"file","name":"two.js"}]},{"type":"file","name":"plain.ts"}]},{"type":"report","directories":2,"files":3}],
  ],
  [
    ["-l", "--prune", "-P", "*.ts"],
    "r\n|-- alias -> ../outside\n|   `-- one.ts\n`-- plain.ts\n\n2 directories, 2 files\n",
    [{"type":"directory","name":"r","contents":[{"type":"link","name":"alias","target":"../outside","contents":[{"type":"file","name":"one.ts"}]},{"type":"file","name":"plain.ts"}]},{"type":"report","directories":2,"files":2}],
  ],
  [
    ["-l", "--prune", "-I", "*.ts"],
    "r\n`-- alias -> ../outside\n    `-- two.js\n\n2 directories, 1 file\n",
    [{"type":"directory","name":"r","contents":[{"type":"link","name":"alias","target":"../outside","contents":[{"type":"file","name":"two.js"}]}]},{"type":"report","directories":2,"files":1}],
  ],
  [
    ["-l", "-d"],
    "r\n|-- alias -> ../outside\n|   `-- empty\n`-- match.ts -> ../outside  [recursive, not followed]\n\n4 directories\n",
    [{"type":"directory","name":"r","contents":[{"type":"link","name":"alias","target":"../outside","contents":[{"type":"directory","name":"empty"}]},{"type":"link","name":"match.ts","target":"../outside","contents":[{"error": "recursive, not followed"}]}]},{"type":"report","directories":4}],
  ],
  [
    ["-l", "-d", "-P", "*.ts"],
    "r\n|-- alias -> ../outside\n|   `-- empty\n`-- match.ts -> ../outside  [recursive, not followed]\n\n4 directories\n",
    [{"type":"directory","name":"r","contents":[{"type":"link","name":"alias","target":"../outside","contents":[{"type":"directory","name":"empty"}]},{"type":"link","name":"match.ts","target":"../outside","contents":[{"error": "recursive, not followed"}]}]},{"type":"report","directories":4}],
  ],
  [
    ["-l", "-d", "-I", "*.ts"],
    "r\n`-- alias -> ../outside\n    `-- empty\n\n3 directories\n",
    [{"type":"directory","name":"r","contents":[{"type":"link","name":"alias","target":"../outside","contents":[{"type":"directory","name":"empty"}]}]},{"type":"report","directories":3}],
  ],
  [
    ["-l", "--prune", "-d"],
    "r\n|-- alias -> ../outside\n|   `-- empty\n`-- match.ts -> ../outside  [recursive, not followed]\n\n4 directories\n",
    [{"type":"directory","name":"r","contents":[{"type":"link","name":"alias","target":"../outside","contents":[{"type":"directory","name":"empty"}]},{"type":"link","name":"match.ts","target":"../outside","contents":[{"error": "recursive, not followed"}]}]},{"type":"report","directories":4}],
  ],
  [
    ["-l", "--prune", "-d", "-P", "*.ts"],
    "r\n|-- alias -> ../outside\n|   `-- empty\n`-- match.ts -> ../outside  [recursive, not followed]\n\n4 directories\n",
    [{"type":"directory","name":"r","contents":[{"type":"link","name":"alias","target":"../outside","contents":[{"type":"directory","name":"empty"}]},{"type":"link","name":"match.ts","target":"../outside","contents":[{"error": "recursive, not followed"}]}]},{"type":"report","directories":4}],
  ],
  [
    ["-l", "--prune", "-d", "-I", "*.ts"],
    "r\n`-- alias -> ../outside\n    `-- empty\n\n3 directories\n",
    [{"type":"directory","name":"r","contents":[{"type":"link","name":"alias","target":"../outside","contents":[{"type":"directory","name":"empty"}]}]},{"type":"report","directories":3}],
  ],
] as const;

test("tree prunes empty repeated aliases while preserving nonpruning controls", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await mkdirFusePath(fs, "/r");
  await mkdirFusePath(fs, "/outside/empty", { recursive: true });
  for (const name of ["r/plain.ts", "outside/one.ts", "outside/two.js"]) {
    await writeFuseFile(fs, `/${name}`, new Uint8Array());
  }
  for (const name of ["alias", "match.ts"]) await symlinkFusePath(fs, "../outside", `/r/${name}`);
  for (const [args, text, json] of cases) {
    for (const format of ["--charset=ASCII", "-Ji"]) await t.test([format, ...args].join(" "), async () => {
      let stdout = "", stderr = "";
      const result = await createTreeCommand().execute({
        command: "tree", args: [format, ...args, "r"], cwd: "/", fs,
        env: { LC_ALL: "C.UTF-8", TZ: "UTC" }, signal: AbortSignal.timeout(5000),
        stdin: (async function* () {})(),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, 0);
      assert.equal(stderr, "");
      if (format === "-Ji") assert.deepEqual(JSON.parse(stdout), json);
      else assert.equal(stdout, text);
    });
  }
});
