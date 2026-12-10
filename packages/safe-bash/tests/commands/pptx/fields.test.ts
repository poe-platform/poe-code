import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import test, { before, after, mock } from "node:test";
import {
  addConnector,
  addShape,
  readDrawing,
  createPptxCommandEngine,
  createPresentation,
  readFields,
  readConnectors,
  readShapes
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

test("connector commands round trip quoted paths through a shell script and SDK", async () => {
  const { shell, volume } = await fixture();
  await writeFuseFile(volume, "/work/input deck.pptx", Buffer.from(await createPresentation({ slides: [{}] }, context)));
  await writeFuseFile(volume, "/work/connectors.sh", Buffer.from(`pptx connectors add 'input deck.pptx' --slide 1 --kind ELBOW --begin-x 1in --begin-y 2in --end-x 3in --end-y 4in --output 'joined deck.pptx' --json
pptx connectors list 'joined deck.pptx' --json`));
  const result = await shell.exec("sh connectors.sh");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout.trim().split("\n").at(-1)!).data.records.length, 1);
  const records = await readConnectors(
    await readFuseFile(volume, "/work/joined deck.pptx"),
    {},
    context
  );
  assert.equal(records.length, 1);
  assert.deepEqual(
    [records[0]!.kind, records[0]!.beginX, records[0]!.beginY, records[0]!.endX, records[0]!.endY],
    [2, 914400, 1828800, 2743200, 3657600]
  );
  const sdk = await addConnector(
    await readFuseFile(volume, "/work/input deck.pptx"),
    {
      slide: 1,
      update: {
        kind: "ELBOW",
        beginX: { value: 1, unit: "in" },
        beginY: { value: 2, unit: "in" },
        endX: { value: 3, unit: "in" },
        endY: { value: 4, unit: "in" }
      }
    },
    context
  );
  assert.deepEqual(
    await readFuseFile(volume, "/work/joined deck.pptx"),
    sdk.bytes
  );
  const original = Buffer.from(await readFuseFile(volume, "/work/joined deck.pptx"));
  const invalid = await shell.exec(
    "pptx connectors set 'joined deck.pptx' --all --site -1 --in-place --json"
  );
  assert.equal(invalid.exitCode, 2);
  assert.deepEqual(Buffer.from(await readFuseFile(volume, "/work/joined deck.pptx")), original);
});

test("connector target rebinding and deletion policy survive shell publication", async () => {
  const { shell, volume } = await fixture();
  await writeFuseFile(volume, "/work/deck.pptx", Buffer.from(await createPresentation(
      {
        slides: [
          {
            shapes: [
              { name: "Left", x: 0, y: 0, width: 100, height: 100, text: "" },
              { name: "Right", x: 200, y: 0, width: 100, height: 100, text: "" }
            ]
          }
        ]
      },
      context
    )));
  const bytes = () => readFuseFile(volume, "/work/deck.pptx");
  let targets = await readShapes(await bytes(), {}, context);
  const add = await shell.exec(
    `pptx connectors add deck.pptx --slide 1 --kind STRAIGHT --begin-x 0emu --begin-y 0emu --end-x 400emu --end-y 400emu --begin-target '${JSON.stringify(targets[0]!.location)}' --site 0 --in-place --json`
  );
  assert.equal(add.exitCode, 0, add.stderr);
  targets = await readShapes(await bytes(), {}, context);
  const connectors = await readConnectors(await bytes(), {}, context);
  const rebound = await shell.exec(
    `pptx connectors set deck.pptx --select '${connectors[0]!.token}' --begin-target '${JSON.stringify(targets[1]!.location)}' --site 3 --in-place --json`
  );
  assert.equal(rebound.exitCode, 0, rebound.stderr);
  assert.deepEqual((await readConnectors(await bytes(), {}, context))[0]!.beginTarget, {
    objectId: 3,
    site: 3
  });
  const original = await bytes();
  const rejected = await shell.exec(
    "pptx shapes remove deck.pptx --slide 1 --shape Right --in-place --json"
  );
  assert.equal(rejected.exitCode, 1);
  assert.deepEqual(await bytes(), original);
  const removed = await shell.exec(
    "pptx shapes remove deck.pptx --slide 1 --shape Right --detach-policy detach --in-place --json"
  );
  assert.equal(removed.exitCode, 0, removed.stderr);
  const detached = (await readConnectors(await bytes(), {}, context))[0]!;
  assert.equal(detached.beginTarget, null);
  assert.deepEqual([detached.beginX, detached.beginY], [300, 50]);
  const deleted = await shell.exec(
    `pptx connectors remove deck.pptx --select '${detached.token}' --in-place --json`
  );
  assert.equal(deleted.exitCode, 0, deleted.stderr);
  assert.deepEqual(await readConnectors(await bytes(), {}, context), []);
});

test("field caches round trip through a registered shell script and SDK", async () => {
  const { shell, volume } = await fixture();
  await writeFuseFile(volume, "/work/deck.pptx", Buffer.from(await createPresentation(
      {
        slides: [{ shapes: [{ name: "Date", x: 0, y: 0, width: 20, height: 20, text: "Label " }] }]
      },
      context
    )));
  await writeFuseFile(volume, "/work/fields.sh", Buffer.from(`pptx fields add deck.pptx --slide 1 --shape Date --kind date --update explicit --text '明日 é 🐚' --timestamp 2026-09-13T12:00:00Z --output dated.pptx --json
pptx fields set dated.pptx --all --update preserve --in-place --json
pptx fields get dated.pptx --json`));
  const result = await shell.exec("sh fields.sh");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(
    JSON.parse(result.stdout.trim().split("\n").at(-1)!).data.items[0].fields.find(
      (field: { name: string }) => field.name === "cachedText"
    ).value.value,
    "明日 é 🐚"
  );
  assert.equal(
    (
      await readFields(
        await readFuseFile(volume, "/work/dated.pptx"),
        {},
        context
      )
    )[0]!.cachedText,
    "明日 é 🐚"
  );
  const invalid = await shell.exec(
    "pptx fields set dated.pptx --all --update explicit --text 'Later' --dry-run --json"
  );
  assert.equal(invalid.exitCode, 2);
  const removed = await shell.exec("pptx fields remove dated.pptx --all --in-place --json");
  assert.equal(removed.exitCode, 0, removed.stderr);
  assert.deepEqual(
    await readFields(
      await readFuseFile(volume, "/work/dated.pptx"),
      {},
      context
    ),
    []
  );
});

test("drawing commands preserve theme paint through a quoted virtual script and SDK", async () => {
  const { shell, volume } = await fixture();
  const shape = await addShape(
    await createPresentation({ slides: [{}] }, context),
    {
      slide: 1,
      update: {
        kind: "RECTANGLE",
        name: "Panel",
        left: { value: 0, unit: "emu" },
        top: { value: 0, unit: "emu" },
        width: { value: 100, unit: "emu" },
        height: { value: 100, unit: "emu" }
      }
    },
    context
  );
  await writeFuseFile(volume, "/work/input deck.pptx", Buffer.from(shape.bytes));
  await writeFuseFile(volume, "/work/paint.sh", Buffer.from(`pptx shapes drawing set 'input deck.pptx' --slide 1 --shape Panel --fill-kind solid --color '{"theme":"accent3","opacity":0.5}' --output 'painted deck.pptx' --json
pptx shapes drawing get 'painted deck.pptx' --slide 1 --shape Panel --json`));
  const result = await shell.exec("sh paint.sh");
  assert.equal(result.exitCode, 0, result.stderr);
  const record = JSON.parse(result.stdout.trim().split("\n").at(-1)!).data.records[0];
  assert.equal(record.drawing.fill.color.theme, "accent3");
  const sdk = await readDrawing(
    await readFuseFile(volume, "/work/painted deck.pptx"),
    { slide: 1, shape: "Panel" },
    context
  );
  assert.equal(sdk[0]!.drawing.fill.color?.opacity, 0.5);
  await shell.dispose();
});

test("drawing commands preserve mixed gradient colors, patterned lines and explicit inheritance", async () => {
  const { shell, volume } = await fixture();
  await writeFuseFile(volume, "/work/deck.pptx", Buffer.from(await createPresentation(
      { slides: [{ shapes: [{ name: "Panel", x: 0, y: 0, width: 100, height: 100, text: "" }] }] },
      context
    )));
  const bytes = () => readFuseFile(volume, "/work/deck.pptx");
  const gradient = {
    kind: "gradient",
    angle: -90,
    stops: [
      { position: 0, color: { theme: "accent4", opacity: 0 } },
      { position: 1, color: { rgb: "123456", opacity: 1 } }
    ]
  };
  const line = {
    width: { value: 2, unit: "pt" },
    dash: "dash",
    fill: {
      kind: "pattern",
      preset: "cross",
      foreground: { theme: "accent2", opacity: 0.5 },
      background: "ABCDEF"
    }
  };
  try {
    const painted = await shell.exec(
      `pptx shapes drawing set deck.pptx --slide 1 --shape Panel --fill '${JSON.stringify(gradient)}' --line '${JSON.stringify(line)}' --in-place --json`
    );
    assert.equal(painted.exitCode, 0, painted.stderr);
    const drawing = (await readDrawing(await bytes(), { slide: 1, shape: "Panel" }, context))[0]!.drawing;
    assert.equal(drawing.fill.kind, "gradient");
    assert.equal(drawing.fill.angle, 270);
    assert.deepEqual(
      drawing.fill.stops?.map((stop) => [
        stop.position,
        stop.color?.theme,
        stop.color?.rgb,
        stop.color?.opacity
      ]),
      [
        [0, "accent4", null, 0],
        [1, null, "123456", 1]
      ]
    );
    assert.equal(drawing.line.width, 25400);
    assert.equal(drawing.line.dash, "dash");
    assert.equal(drawing.line.fill.kind, "pattern");
    assert.equal(drawing.line.fill.foreground?.theme, "accent2");
    assert.equal(drawing.line.fill.foreground?.opacity, 0.5);
    assert.equal(drawing.line.fill.background?.rgb, "ABCDEF");
    for (const kind of ["none", "inherit"]) {
      const changed = await shell.exec(
        `pptx shapes drawing set deck.pptx --slide 1 --shape Panel --fill-kind ${kind} --in-place --json`
      );
      assert.equal(changed.exitCode, 0, changed.stderr);
      assert.equal(
        (await readDrawing(await bytes(), { slide: 1, shape: "Panel" }, context))[0]!.drawing.fill.kind,
        kind
      );
    }
    const shadow = await shell.exec(
      `pptx shapes effects set deck.pptx --slide 1 --shape Panel --shadow true --opacity 0.25 --shadow-blur 3pt --shadow-color '{"theme":"accent5"}' --in-place --json`
    );
    assert.equal(shadow.exitCode, 0, shadow.stderr);
    const inspected = await shell.exec(
      "pptx shapes drawing get deck.pptx --slide 1 --shape Panel --json"
    );
    assert.equal(inspected.exitCode, 0, inspected.stderr);
    const effect = JSON.parse(inspected.stdout).data.records[0].drawing.shadow;
    assert.deepEqual(
      [effect.blur, effect.distance, effect.color.theme, effect.opacity],
      [38100, 0, "accent5", 0.25]
    );
    for (const args of [
      `--fill '{"kind":"solid","color":{"rgb":"123456","theme":"accent1"}}'`,
      `--fill '{"kind":"solid","color":{"rgb":"123456","opacity":1.01}}'`,
      `--line '{"width":{"value":-1,"unit":"pt"}}'`
    ]) {
      const original = await bytes();
      const rejected = await shell.exec(
        `pptx shapes drawing set deck.pptx --slide 1 --shape Panel ${args} --in-place --json`
      );
      assert.equal(rejected.exitCode, 2, rejected.stderr);
      assert.equal(JSON.parse(rejected.stdout).affected, 0);
      assert.deepEqual(await bytes(), original);
    }
  } finally {
    await shell.dispose();
  }
});
