import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import test, { before, after, mock } from "node:test";
import {
  createPptxCommandEngine,
  createPresentation,
  readAnimations,
  mutateAnimations
} from "safe-bash-pptx-engine";
import { pptxCommands } from "../../../src/commands/pptx/index.js";
import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { Shell } from "../../../src/shell/index.js";

const context = {
  limits: { maxBytes: 262144, maxReads: 1000, chunkBytes: 4096 },
  archiveLimits: {
    maxArchiveBytes: 262144,
    maxEntryBytes: 65536,
    maxTotalBytes: 262144,
    maxMembers: 64,
    maxPathBytes: 256,
    maxDepth: 16,
    maxPaxBytes: 1024,
    maxTextBytes: 65536,
    chunkSize: 4096
  },
  xmlLimits: { maxBytes: 65536, maxNodes: 4000, maxDepth: 32 },
  relationshipLimits: { maxBytes: 65536, maxParts: 64, maxRelationships: 64 }
};
before(() => {
  const timer = globalThis.setTimeout;
  mock.method(globalThis, "setTimeout", ((callback: () => void, delay: number) =>
    delay === 0 ? setImmediate(callback) : timer(callback, delay)) as typeof setTimeout);
});
after(() => mock.restoreAll());
async function fixture(engineContext = context) {
  const volume = createMemoryFuseFileSystem();
  await mkdirFusePath(volume, "/work");
  const fs = { ...volume };
  const shell = new Shell({ fs, cwd: "/work" }).use(
    pptxCommands({
      engine: createPptxCommandEngine({
        context: engineContext,
        maxOutputBytes: 262144,
        maxArgumentBytes: 65536
      })
    })
  );
  return { shell, fs, volume };
}


test("shape animation scripts publish SDK-equivalent edits and reject unsafe dependencies", async () => {
  const { shell, volume } = await fixture();
  const input = await createPresentation({ slides: [{ shapes: [
    { name: "Badge", text: "Badge", x: 0, y: 0, width: 100, height: 100 }
  ] }] }, context);
  await writeFuseFile(volume, "/work/input deck.pptx", Buffer.from(input));
  const target = { slide: { coordinateSystem: "one-based" as const, value: 1 }, shape: "Badge" };
  await writeFuseFile(volume, "/work/animate.sh", Buffer.from("pptx animations add 'input deck.pptx' --kind fade-in --trigger on-click --target '" + JSON.stringify({ slide: 1, shape: "Badge" }) + "' --duration 751 --delay 17 --output 'animated deck.pptx' --json\n" +
    "pptx animations get 'animated deck.pptx' --slide 1 --json"));
  try {
    const output = await shell.exec("sh animate.sh");
    assert.equal(output.exitCode, 0, output.stderr);
    const bytes = await readFuseFile(volume, "/work/animated deck.pptx");
    const sdk = await mutateAnimations(input, "add", { target, kind: "fade-in", trigger: "on-click", duration: 751, delay: 17 }, context);
    assert.deepEqual(bytes, sdk.bytes);
    const graph = await readAnimations(bytes, {}, context);
    assert.deepEqual(graph[0]!.targetShapeIds, ["2"]);
    assert.deepEqual(graph[0]!.diagnostics, []);
    const invalid = await shell.exec("pptx animations set 'animated deck.pptx' --slide 1 --duration 1s --in-place --json");
    assert.equal(invalid.exitCode, 2);
    assert.deepEqual(await readFuseFile(volume, "/work/animated deck.pptx"), bytes);
    const removal = await shell.exec("pptx animations remove 'animated deck.pptx' --slide 1 --shape Badge --in-place --json");
    assert.equal(removal.exitCode, 0, removal.stderr);
    const empty = await readAnimations(await readFuseFile(volume, "/work/animated deck.pptx"), {}, context);
    assert.deepEqual(empty[0]!.targetShapeIds, []);
    assert.equal(empty[0]!.nodes.some(node => node.effectType !== null), false);
    await writeFuseFile(volume, "/work/operations.json", Buffer.from(JSON.stringify({ version: 1, operations: [
      { operation: "animations.add", arguments: { kind: "pulse", trigger: "on-click", target: { slide: 1, shape: "Badge" } } },
      { operation: "animations.set", arguments: { delay: 21 }, options: { slide: 1, shape: "Badge" } }
    ] })));
    const batched = await shell.exec("pptx batch 'animated deck.pptx' --ops-file operations.json --in-place --json");
    assert.equal(batched.exitCode, 0, batched.stderr);
    assert.equal(JSON.parse(batched.stdout).affected, 2);
    assert.deepEqual(JSON.parse(batched.stdout).data.results.map((entry: { operation: string }) => entry.operation), ["animations.add", "animations.set"]);
    assert.equal(JSON.parse(batched.stdout).data.outputs.length, 1);
  } finally { await shell.dispose(); }
});
