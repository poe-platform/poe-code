import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import test, { before, after, mock } from "node:test";
import {
  addTable,
  mutateTables,
  createPresentation,
  createPptxCommandEngine,
  type TableUpdate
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

for (const scenario of [
  {
    label: "creation width below column count",
    action: "add",
    flags: "--rows 2 --columns 2 --left 0emu --top 0emu --width 1emu --height 2emu",
    update: {
      rows: 2,
      columns: 2,
      left: { value: 0, unit: "emu" },
      top: { value: 0, unit: "emu" },
      width: { value: 1, unit: "emu" },
      height: { value: 2, unit: "emu" }
    }
  },
  {
    label: "creation height below row count",
    action: "add",
    flags: "--rows 2 --columns 2 --left 0emu --top 0emu --width 2emu --height 1emu",
    update: {
      rows: 2,
      columns: 2,
      left: { value: 0, unit: "emu" },
      top: { value: 0, unit: "emu" },
      width: { value: 2, unit: "emu" },
      height: { value: 1, unit: "emu" }
    }
  },
  {
    label: "zero row height",
    action: "set",
    flags: "--table 1 --cell 1,1 --row-height 0emu",
    update: { rowHeight: { value: 0, unit: "emu" } }
  },
  {
    label: "zero column width",
    action: "set",
    flags: "--table 1 --cell 1,1 --column-width 0emu",
    update: { columnWidth: { value: 0, unit: "emu" } }
  },
  {
    label: "resized width below column count",
    action: "set",
    flags: "--table 1 --width 1emu",
    update: { width: { value: 1, unit: "emu" } }
  },
  {
    label: "resized height below row count",
    action: "set",
    flags: "--table 1 --height 1emu",
    update: { height: { value: 1, unit: "emu" } }
  }
] satisfies readonly { label: string; action: string; flags: string; update: TableUpdate }[]) {
  test(`table ${scenario.label} rejects without publishing`, async () => {
    const { shell, fs, volume } = await fixture();
    const empty = await createPresentation({ slides: [{}] }, context);
    const initial =
      scenario.action === "add"
        ? empty
        : (
            await addTable(
              empty,
              {
                slide: 1,
                update: {
                  rows: 2,
                  columns: 2,
                  left: { value: 0, unit: "emu" },
                  top: { value: 0, unit: "emu" },
                  width: { value: 2, unit: "emu" },
                  height: { value: 2, unit: "emu" },
                  data: [
                    ["Spruce", "Alder"],
                    ["Willow", "Aspen"]
                  ]
                }
              },
              context
            )
          ).bytes;
    const unchanged = new Uint8Array(initial);
    await writeFuseFile(volume, "/work/deck.pptx", Buffer.from(initial));
    const sentinel = new Uint8Array([80, 75, 7, 8, 22]);
    await writeFuseFile(volume, "/work/existing.pptx", Buffer.from(sentinel));
    const writes = mock.fn(fs.publish!);
    fs.publish = writes;
    try {
      for (const destination of ["--in-place", "--output existing.pptx --force"]) {
        const result = await shell.exec(
          `pptx tables ${scenario.action} deck.pptx --slide 1 ${scenario.flags} ${destination} --json`
        );
        assert.equal(result.exitCode, 2, result.stdout + result.stderr);
        const body = JSON.parse(result.stdout);
        assert.deepEqual(
          [body.operation, body.ok, body.data, body.affected],
          [`tables.${scenario.action}`, false, null, 0]
        );
        assert.equal(body.errors[0].code, "invalid-value");
        assert.equal(writes.mock.callCount(), 0);
        assert.deepEqual(
          await readFuseFile(volume, "/work/deck.pptx"),
          unchanged
        );
        assert.deepEqual(
          await readFuseFile(volume, "/work/existing.pptx"),
          sentinel
        );
      }
      await assert.rejects(
        scenario.action === "add"
          ? addTable(initial, { slide: 1, update: scenario.update }, context)
          : mutateTables(
              initial,
              {
                slide: 1,
                table: 1,
                ...(scenario.flags.includes("--cell") ? { cell: "1,1" } : {}),
                update: scenario.update
              },
              context
            ),
        { code: "invalid-value" }
      );
      assert.deepEqual(initial, unchanged);
    } finally {
      await shell.dispose();
    }
  });
}
