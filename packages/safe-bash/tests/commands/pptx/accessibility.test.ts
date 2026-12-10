import { mkdirFusePath, readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import test, { before, after, mock } from "node:test";
import { createPresentation, createPptxCommandEngine, readAccessibility } from "safe-bash-pptx-engine";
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
async function fixture() {
  const volume = createMemoryFuseFileSystem();
  await mkdirFusePath(volume, "/work");
  const fs = { ...volume };
  const shell = new Shell({ fs, cwd: "/work" }).use(
    pptxCommands({
      engine: createPptxCommandEngine({ context, maxOutputBytes: 262144, maxArgumentBytes: 65536 })
    })
  );
  return { volume, shell };
}
test("accessibility metadata survives quoted virtual script edits and SDK inspection", async () => {
  const { volume, shell } = await fixture();
  await writeFuseFile(volume, "/work/input deck.pptx", Buffer.from(await createPresentation(
      {
        slides: [
          {
            shapes: [
              { name: "Garden view", x: 0, y: 0, width: 100, height: 100, text: "Courtyard" }
            ]
          }
        ]
      },
      context
    )));
  await writeFuseFile(volume, "/work/accessibility.sh", Buffer.from("pptx accessibility set 'input deck.pptx' --slide 1 --shape 'Garden view' --alt-text 'Two benches & a fountain' --title 'Garden at noon' --decorative false --output 'accessible deck.pptx' --json\npptx accessibility get 'accessible deck.pptx' --json"));
  try {
    const result = await shell.exec("sh accessibility.sh");
    assert.equal(result.exitCode, 0, result.stdout + result.stderr);
    const [updated, listed] = result.stdout
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    assert.equal(updated.operation, "accessibility.set");
    assert.equal(updated.affected, 1);
    assert.equal(listed.data.objects[0].description, "Two benches & a fountain");
    assert.equal(listed.data.objects[0].decorative, false);
    const report = await readAccessibility(
      await readFuseFile(volume, "/work/accessible deck.pptx"),
      {},
      context
    );
    assert.equal(report.objects[0]!.title, "Garden at noon");
    assert.equal(report.objects[0]!.altText, "Two benches & a fountain");
    assert.equal(report.order, "structural");
    assert.deepEqual(
      report.objects.map((object) => object.structuralOrder),
      [1]
    );
  } finally {
    await shell.dispose();
  }
});
test("accessibility rejects invalid intent and preserves input during dry run", async () => {
  const { volume, shell } = await fixture();
  const original = await createPresentation(
    {
      slides: [{ shapes: [{ name: "Frame", x: 0, y: 0, width: 100, height: 100, text: "Border" }] }]
    },
    context
  );
  await writeFuseFile(volume, "/work/deck.pptx", Buffer.from(original));
  try {
    const dry = await shell.exec(
      "pptx accessibility set deck.pptx --all --decorative true --dry-run --json"
    );
    assert.equal(dry.exitCode, 0, dry.stdout + dry.stderr);
    assert.equal(JSON.parse(dry.stdout).affected, 1);
    assert.deepEqual(await readFuseFile(volume, "/work/deck.pptx"), original);
    for (const flags of [
      "--decorative yes --slide 1",
      "--title title",
      "--slide 1",
      "--description text --slide 1"
    ]) {
      const rejected = await shell.exec(
        `pptx accessibility set deck.pptx ${flags} --output rejected.pptx --json`
      );
      assert.equal(rejected.exitCode, 2, rejected.stdout + rejected.stderr);
      assert.equal((await statFusePath(volume, "/work/rejected.pptx").then(() => true, error => { if (error.code === "ENOENT") return false; throw error; })), false);
    }
    const missing = await shell.exec(
      "pptx accessibility get deck.pptx --slide 1 --shape Missing --json"
    );
    assert.equal(missing.exitCode, 1, missing.stdout + missing.stderr);
    const help = await shell.exec("pptx accessibility --help");
    assert.equal(help.exitCode, 0);
    assert.ok(help.stdout.includes("structural"));
    const schema = await shell.exec("pptx schema accessibility set --json");
    assert.equal(schema.exitCode, 0, schema.stdout + schema.stderr);
    assert.equal(
      JSON.parse(schema.stdout).data.operations["accessibility.set"].options.properties.decorative
        .type,
      "boolean"
    );
  } finally {
    await shell.dispose();
  }
});
