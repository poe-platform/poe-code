import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { basicCommands } from "../../../../src/commands/basic.js";
import { Shell } from "../../../../src/shell/shell.js";
import { jobsExtension } from "../../../../src/shell/extensions/jobs/index.js";

const reference: { cases: { name: string; source: string; stdout: string; stderr: string; exitCode: number }[] } =
  JSON.parse(readFileSync(new URL("./pipeline-retirement-reference.json", import.meta.url), "utf8"));

for (const recorded of reference.cases) test(recorded.name, async context => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), extensions: [jobsExtension()] });
  for (const command of basicCommands()) shell.register(command);
  context.after(() => shell.dispose());
  const result = await shell.exec(recorded.source);
  assert.equal(result.stdout, recorded.stdout);
  assert.equal(result.stderr, recorded.stderr);
  assert.equal(result.exitCode, recorded.exitCode);
});
