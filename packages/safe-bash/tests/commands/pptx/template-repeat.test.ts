import { mkdirFusePath, readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import test, { before, after, mock } from "node:test";
import { compileJsonSchema } from "toolcraft-schema";
import * as pptx from "safe-bash-pptx-engine";
import { createPptxCommandEngine, createPresentation } from "safe-bash-pptx-engine";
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
    delay === 0 ? queueMicrotask(callback) : timer(callback, delay)) as typeof setTimeout);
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

function repeat(
  records: readonly string[],
  mediaPolicy: "shared-media" | "isolated-instance" = "shared-media"
) {
  return {
    kind: "repeat" as const,
    slides: [4, 2],
    records: records.map((text) =>
      [4, 2].map((slide) => ({
        kind: "text" as const,
        name: "item",
        scope: "slides" as const,
        slide,
        cardinality: "one" as const,
        text
      }))
    ),
    mediaPolicy
  };
}

async function originalDeck() {
  return createPresentation(
    {
      slides: ["Opening", "Left {{item}}", "Middle", "Right {{item}}"].map((text) => ({
        shapes: [{ name: "Caption", x: 0, y: 0, width: 100, height: 100, text }]
      }))
    },
    context
  );
}

for (const mediaPolicy of ["shared-media", "isolated-instance"] as const) {
  for (const [label, values, expected] of [
    ["zero", [], ["Opening", "Middle"]],
    ["one", ["海 {literal}"], ["Opening", "Right 海 {literal}", "Left 海 {literal}", "Middle"]],
    [
      "many",
      ["Alpha", "Beta"],
      ["Opening", "Right Alpha", "Left Alpha", "Right Beta", "Left Beta", "Middle"]
    ]
  ] as const) {
    test(`repeat CLI replaces prototypes for ${label} records with ${mediaPolicy}`, async () => {
      const { shell, volume } = await fixture();
      const input = await originalDeck();
      await writeFuseFile(volume, "/work/deck.pptx", Buffer.from(input));
      const data = repeat(values, mediaPolicy);
      try {
        const result = await shell.exec(
          `pptx template apply deck.pptx --data-json '${JSON.stringify(data)}' --output result.pptx --json`
        );
        assert.equal(result.exitCode, 0, result.stdout + result.stderr);
        const envelope = JSON.parse(result.stdout);
        assert.equal(envelope.ok, true);
        assert.equal(envelope.operation, "template.apply");
        assert.deepEqual(envelope.errors, []);
        assert.deepEqual(
          envelope.data.effects.map((effect: { action: string }) => effect.action),
          values.length === 0
            ? ["remove", "remove"]
            : [
                ...Array.from({ length: 2 * values.length }, () => "add"),
                ...Array.from({ length: 2 * values.length }, () => "replace")
              ]
        );
        const bytes = await readFuseFile(volume, "/work/result.pptx");
        assert.deepEqual(bytes, (await pptx.applyTemplateRepeat(input, data, context)).bytes);
        const text = await pptx.readPresentationText(bytes, {}, context);
        assert.equal(text.text, expected.join("\n"));
        assert.deepEqual(await readFuseFile(volume, "/work/deck.pptx"), input);
        const repeated = await shell.exec(
          `pptx template apply deck.pptx --data-json '${JSON.stringify(data)}' --output again.pptx --json`
        );
        assert.equal(repeated.exitCode, 0, repeated.stdout + repeated.stderr);
        assert.deepEqual(await readFuseFile(volume, "/work/again.pptx"), bytes);
      } finally {
        await shell.dispose();
      }
    });
  }
}

test("repeat file input validates dry-run without publishing", async () => {
  const { shell, fs, volume } = await fixture();
  const publication = mock.fn(fs.publish!);
  fs.publish = publication;
  const input = await originalDeck();
  const data = JSON.stringify(repeat(["First", "Second"]));
  await writeFuseFile(volume, "/work/deck.pptx", Buffer.from(input));
  await writeFuseFile(volume, "/work/records.json", Buffer.from(data));
  try {
    const result = await shell.exec(
      "pptx template apply deck.pptx --data-file records.json --output result.pptx --dry-run --json"
    );
    assert.equal(result.exitCode, 0, result.stdout + result.stderr);
    assert.equal(JSON.parse(result.stdout).ok, true);
    assert.equal(publication.mock.callCount(), 0);
    assert.equal((await statFusePath(volume, "/work/result.pptx").then(() => true, error => { if (error.code === "ENOENT") return false; throw error; })), false);
    assert.equal(Buffer.from(await readFuseFile(volume, "/work/records.json")).toString("utf8"), data);
    assert.deepEqual(await readFuseFile(volume, "/work/deck.pptx"), input);
    const applied = await shell.exec(
      "pptx template apply deck.pptx --data-file records.json --output result.pptx --json"
    );
    assert.equal(applied.exitCode, 0, applied.stdout + applied.stderr);
    assert.equal(publication.mock.callCount(), 1);
    assert.deepEqual(
      await readFuseFile(volume, "/work/result.pptx"),
      (await pptx.applyTemplateRepeat(input, repeat(["First", "Second"]), context)).bytes
    );
  } finally {
    await shell.dispose();
  }
});

test("repeat later invalid records preserve the source and existing destination atomically", async () => {
  const { shell, fs, volume } = await fixture();
  const publication = mock.fn(fs.publish!);
  fs.publish = publication;
  const input = await originalDeck();
  const sentinel = new Uint8Array([31, 41, 59]);
  await writeFuseFile(volume, "/work/deck.pptx", Buffer.from(input));
  await writeFuseFile(volume, "/work/existing.pptx", Buffer.from(sentinel));
  const valid = repeat(["Ready", "Later"]);
  try {
    for (const [record, exitCode, code] of [
      [{ ...valid.records[1]![0]!, name: "missing" }, 1, "missing-binding"],
      [{ ...valid.records[1]![0]!, text: { expression: "globalThis" } }, 2, "invalid-value"]
    ] as const) {
      const data = { ...valid, records: [valid.records[0], [record, valid.records[1]![1]]] };
      for (const destination of ["--output existing.pptx --force", "--in-place"]) {
        const result = await shell.exec(
          `pptx template apply deck.pptx --data-json '${JSON.stringify(data)}' ${destination} --json`
        );
        assert.equal(result.exitCode, exitCode, result.stdout + result.stderr);
        const envelope = JSON.parse(result.stdout);
        assert.equal(envelope.ok, false);
        assert.equal(envelope.affected, 0);
        assert.equal(envelope.data, null);
        assert.equal(envelope.errors[0].code, code);
        assert.equal(publication.mock.callCount(), 0);
        assert.deepEqual(await readFuseFile(volume, "/work/deck.pptx"), input);
        assert.deepEqual(
          await readFuseFile(volume, "/work/existing.pptx"),
          sentinel
        );
      }
    }
  } finally {
    await shell.dispose();
  }
});

test("repeat schema admits explicit policies and rejects ambiguous or executable records", async () => {
  const { shell } = await fixture();
  try {
    const result = await shell.exec("pptx schema template apply --json");
    assert.equal(result.exitCode, 0, result.stdout + result.stderr);
    const schema = JSON.parse(result.stdout).data.operations["template.apply"];
    const validator = compileJsonSchema(schema.bindings);
    for (const mediaPolicy of ["shared-media", "isolated-instance"] as const) {
      assert.equal(validator.validate(repeat([], mediaPolicy)).ok, true);
      assert.equal(validator.validate(repeat(["Ready"], mediaPolicy)).ok, true);
    }
    const valid = repeat(["Ready"]);
    for (const invalid of [
      { ...valid, mediaPolicy: "automatic" },
      { ...valid, slides: [] },
      { ...valid, slides: [0] },
      { ...valid, slides: [2, 2] },
      { ...valid, expression: "1 + 1" },
      { ...valid, records: [[{ ...valid.records[0]![0], text: { expression: "1 + 1" } }]] },
      Object.fromEntries(Object.entries(valid).filter(([key]) => key !== "mediaPolicy"))
    ])
      assert.equal(validator.validate(invalid).ok, false);
    assert.equal(validator.validate(valid.records[0]).ok, true);
  } finally {
    await shell.dispose();
  }
});
