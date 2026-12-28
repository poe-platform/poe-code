import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import type { FuseFileSystem } from "safe-bash-contracts";
import { createTreeCommand } from "./index.js";

async function run(fs: FuseFileSystem, args: string[]) {
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const result = await createTreeCommand().execute({
    command: "tree", args: ["-n", "--noreport", "--charset=ASCII", ...args],
    fs, cwd: "/", env: { LC_ALL: "C", TZ: "UTC" }, signal: new AbortController().signal,
    stdin: (async function* () {})(),
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
  });
  return { ...result, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
}

// Recorded Tree 2.1.1 and 2.2.1 outputs, including the six unsuffixed controls.
for (const flags of [["-f"], ["-l", "-f"], ["-Q", "-f"]]) {
  for (const [operand, root] of [
    ["dir", "dir"], ["dir/", "dir"], ["dir///", "dir"], ["./dir/", "./dir"],
    ["alias", "alias"], ["alias/", "alias"], ["alias///", "alias"], ["./alias/", "./alias"],
  ] as const) {
    test(`tree ${flags.join(" ")} ${operand} trims only trailing root slashes`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      await mkdirFusePath(fs, "/dir/sub", { recursive: true });
      await writeFuseFile(fs, "/dir/leaf", Buffer.from("x"));
      await writeFuseFile(fs, "/dir/sub/child", Buffer.from("y"));
      await symlinkFusePath(fs, "dir", "/alias");
      const quote = flags.includes("-Q") ? '"' : "";
      assert.deepEqual(await run(fs, [...flags, operand]), {
        exitCode: 0, stderr: "",
        stdout: `${quote}${root}${quote}\n|-- ${quote}${root}/leaf${quote}\n\`-- ${quote}${root}/sub${quote}\n    \`-- ${quote}${root}/sub/child${quote}\n`,
      });
      assert.deepEqual(await run(fs, [...flags.filter(flag => flag !== "-f"), operand]), {
        exitCode: 0, stderr: "",
        stdout: `${quote}${operand}${quote}\n|-- ${quote}leaf${quote}\n\`-- ${quote}sub${quote}\n    \`-- ${quote}child${quote}\n`,
      });
    });
  }
}

test("tree -f retains the filesystem root separator", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/leaf", Buffer.from("x"));
  for (const operand of ["/", "//", "///"]) {
    assert.deepEqual(await run(fs, ["-f", operand]), {
      exitCode: 0, stdout: "/\n`-- /leaf\n", stderr: "",
    });
  }
});
