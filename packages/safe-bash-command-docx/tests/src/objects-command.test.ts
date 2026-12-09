import { readFuseDirectory } from "@poe-code/safe-fs/core";
import { streamingFixture } from "../fixtures/streaming-filesystem.js";
import { expect, it } from "vitest";
import { Volume } from "memfs";
import { createDocxInspectionCommandEngine } from "../../src/inspection-command.js";
import { chartFixture, chartContext, sheetMime } from "../../../safe-bash-docx-engine/tests/fixtures/charts.js";
import { r, paragraph } from "../../../safe-bash-docx-engine/tests/fixtures/text.js";

it("inventories inert package bytes through the shared command engine", async () => {
  const input = await chartFixture({
    definitions: [],
    body: paragraph("Original object area"),
    resources: [
      { name: "word/embeddings/book.bin", type: sheetMime, bytes: Uint8Array.of(0, 255, 5) }
    ],
    relationships: [
      {
        owner: "/word/document.xml",
        id: "book",
        type: r + "/package",
        target: "embeddings/book.bin"
      }
    ]
  });
  const volume = Volume.fromJSON({ "/input.docx": Buffer.from(input) });
  let output = "",
    diagnostics = "";
  const result = await createDocxInspectionCommandEngine({ limits: chartContext.limits }).execute({
    args: ["objects", "list", "input.docx", "--json"].map((s) => new TextEncoder().encode(s)),
    cwd: "/",
    signal: chartContext.signal,
    filesystem: streamingFixture(async function* (path) {
        yield new Uint8Array(volume.readFileSync(path) as Buffer);
      }),
    stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: {
      async write(b) {
        output += new TextDecoder().decode(b);
      }
    },
    stderr: {
      async write(b) {
        diagnostics += new TextDecoder().decode(b);
      }
    }
  });
  expect(result.exitCode, diagnostics).toBe(0);
  expect(JSON.parse(output)).toMatchObject({
    operation: "objects.list",
    ok: true,
    data: {
      items: [
        {
          kind: "objects",
          details: { role: "package", resource: { part: "/word/embeddings/book.bin", bytes: 3 } }
        }
      ]
    },
    affected: 0
  });
  expect(volume.readFileSync("/input.docx")).toEqual(Buffer.from(input));
});

it("admits exact stdout limits and rejects one fewer byte before extraction staging", async () => {
  const { publication } = await import("../../../safe-bash-docx-engine/tests/fixtures/object-publication.js");
  const { executeObjectsCommand } = await import("../../src/objects-command.js");
  const { DocumentBudget } = await import("../../../safe-bash-docx-engine/src/budget.js");
  const { validateDocxInvocation } = await import("../../src/command.js");
  const input = await chartFixture({
    definitions: [],
    resources: [
      { name: "word/embeddings/book.bin", type: sheetMime, bytes: Uint8Array.of(0, 255, 5) }
    ],
    relationships: [
      {
        owner: "/word/document.xml",
        id: "book",
        type: r + "/package",
        target: "embeddings/book.bin"
      }
    ]
  });
  const run = async (
    operation: "objects.list" | "objects.extract",
    ceilings: ConstructorParameters<typeof DocumentBudget>[0] = {}
  ) => {
    const { fs, backing } = (await publication(input)),
      budget = new DocumentBudget(ceilings, chartContext.signal);
    const invocation = validateDocxInvocation(
      {
        operation,
        inputs: ["document"],
        options: {
          json: true,
          ...(operation === "objects.extract"
            ? { outputDir: "/out", allowPartialOutput: true }
            : {})
        }
      },
      budget
    );
    const task = executeObjectsCommand(
      invocation,
      input,
      undefined,
      {
        args: [],
        cwd: "/",
        filesystem: fs,
        signal: chartContext.signal,
        stdin: { async *[Symbol.asyncIterator]() {} },
        stdout: { async write() {} },
        stderr: { async write() {} }
      },
      { ...chartContext, budget }
    );
    return { task, backing, budget };
  };
  const full = await run("objects.list"),
    response = await full.task;
  await expect(
    (await run("objects.list", { serializedOutput: response.length })).task
  ).resolves.toEqual(response);
  await expect(
    (await run("objects.list", { serializedOutput: response.length - 1 })).task
  ).rejects.toMatchObject({ code: "limit-exceeded" });
  const extraction = await run("objects.extract"),
    extracted = await extraction.task;
  // Extraction reserves the larger success/failure receipt, including the final newline.
  const envelope = JSON.parse(new TextDecoder().decode(extracted));
  envelope.ok = false;
  envelope.data.complete = false;
  envelope.errors = [
    {
      code: "unsupported-publication",
      message: "Document operation failed: unsupported-publication"
    }
  ];
  for (const entry of envelope.data.entries) entry.published = false;
  envelope.data.manifest.published = false;
  const ceiling = new TextEncoder().encode(JSON.stringify(envelope) + "\n").length;
  await expect(
    (await run("objects.extract", { serializedOutput: ceiling })).task
  ).resolves.toBeInstanceOf(Uint8Array);
  const rejected = await run("objects.extract", { serializedOutput: ceiling - 1 });
  await expect(rejected.task).rejects.toMatchObject({ code: "limit-exceeded" });
  expect((await readFuseDirectory(rejected.backing, "/out")).map(entry => new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(entry.name))).toEqual([]);
});

it("escapes declared resource types in human inventory output", async () => {
  const { executeObjectsCommand } = await import("../../src/objects-command.js");
  const { validateDocxInvocation } = await import("../../src/command.js");
  for (const type of ["application/x-\u202eopaque", 'application/x-opaque; audit="before\tafter"']) {
  const input = await chartFixture({
    definitions: [],
    resources: [
      {
        name: "word/embeddings/item.bin",
        type,
        bytes: Uint8Array.of(1)
      }
    ],
    relationships: [
      {
        owner: "/word/document.xml",
        id: "item",
        type: r + "/package",
        target: "embeddings/item.bin"
      }
    ]
  });
  const task = executeObjectsCommand(
    validateDocxInvocation({ operation: "objects.list", inputs: ["document"], options: {} }),
    input,
    undefined,
    {
      args: [],
      cwd: "/",
      filesystem: streamingFixture(async function* () {
          throw new Error("Unexpected capability read");
        }),
      signal: chartContext.signal,
      stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write() {} },
      stderr: { async write() {} }
    },
    chartContext
  );
  if (type.includes("\u202e")) await expect(task).rejects.toMatchObject({ code: "invalid-package" });
  else {
    const response = new TextDecoder().decode(await task);
    expect(response).toContain("before\\u0009after");
    expect(response).not.toContain("\t");
    expect(response).not.toContain("\u202e");
  }
  }
});
