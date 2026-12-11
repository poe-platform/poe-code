import { expect, it } from "vitest";
import { Volume } from "memfs";
import { createEngine, runCommand, type Workbook } from "../index.js";

const number = (value: number) => ({ kind: "number" as const, value });
function fixture(name = "Second", activeSheet = "first") {
  const original: Workbook = { activeSheet, sheets: [
    { id: "first", name: "First", cells: [{ row: 0, column: 0, value: number(1) }] },
    { id: "second", name, cells: [
      { row: 0, column: 0, value: number(2) }, { row: 1, column: 0, value: number(3) },
      { row: 0, column: 2, value: number(42) }
    ] },
    { id: "third", name: "Unrelated", cells: [{ row: 0, column: 0, value: number(99) }] }
  ] };
  const volume = Volume.fromJSON({ "/input.fixture": "original", "/output.fixture": "keep" });
  let saved: Workbook | undefined;
  const engine = createEngine({ environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { cells: 100, sheets: 3, operations: 30, inputBytes: 100, outputBytes: 100 },
    filesystem: { async read(uri) { return [new Uint8Array(volume.readFileSync(uri) as Uint8Array)]; },
      async write(uri, bytes) { volume.writeFileSync(uri, bytes); } },
    codecs: [{ id: "fixture", description: "Sheet update fixture", extensions: ["fixture"],
      probeContent: () => true, async read() { return original; },
      async write(book) { saved = book; return new TextEncoder().encode("saved"); } }] });
  const errors: string[] = [];
  const operation = { signal: new AbortController().signal, stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { errors.push(new TextDecoder().decode(bytes)); } } };
  const request = { input: { kind: "resource" as const, uri: "/input.fixture" },
    destination: { kind: "resource" as const, uri: "/output.fixture" }, exportType: "fixture" };
  return { original, volume, engine, errors, operation, request, saved: () => saved,
    cli: (expressions: string[]) => runCommand([
      ...expressions.flatMap(expression => ["--set", expression]), "-T", "fixture", "/input.fixture", "/output.fixture"
    ], engine, operation) };
}

it.each([
  ["Second", "Second!", "first"],
  ["A= B", "'A= B'!", "first"],
  ["A= B", '"A= B"!', "first"],
  ["Second", "", "second"]
])("shares literal and formula updates through CLI and SDK: %s / %s", async (name, prefix, active) => {
  const f = fixture(name, active), before = structuredClone(f.original);
  const updateExpressions = [`${prefix}B1:B2==A1+$A$1+First!$A$1`, `${prefix}A1=8`];
  try {
    expect((await f.cli(updateExpressions)).exitCode).toBe(0);
    expect(f.errors).toEqual([]);
    const cli = f.saved()!;
    await f.engine.convert({ ...f.request, updateExpressions }, f.operation);
    expect(f.saved()).toEqual(cli);
    expect(cli.activeSheet).toBe(active);
    expect(cli.sheets[0]).toEqual(before.sheets[0]);
    expect(cli.sheets[2]).toEqual(before.sheets[2]);
    expect(cli.sheets[1]!.cells).toEqual(expect.arrayContaining([
      { row: 0, column: 0, value: number(8) },
      before.sheets[1]!.cells[1], before.sheets[1]!.cells[2],
      expect.objectContaining({ row: 0, column: 1, formula: "=A1+$A$1+First!$A$1", cachedResult: number(17) }),
      expect.objectContaining({ row: 1, column: 1, formula: "=A2+$A$1+First!$A$1", cachedResult: number(12) })
    ]));
    expect(cli.sheets[1]!.cells).toHaveLength(5);
    expect(f.original).toEqual(before);
    expect(f.volume.toJSON()).toEqual({ "/input.fixture": "original", "/output.fixture": "saved" });
  } finally { await f.engine.dispose(); }
});

it.each(["Missing!A1=9", "'Missing sheet'!A1=9"])("rejects unknown sheets without saving through CLI or SDK: %s", async expression => {
  const f = fixture(), before = structuredClone(f.original);
  const updateExpressions = ["Second!A1=8", expression];
  try {
    expect((await f.cli(updateExpressions)).exitCode).toBe(1);
    expect(f.errors).toEqual([`Failed to set cell ${expression}\n`]);
    await expect(f.engine.convert({ ...f.request, updateExpressions }, f.operation))
      .rejects.toMatchObject({ code: "invalid-request", message: `Failed to set cell ${expression}` });
    expect(f.saved()).toBeUndefined();
    expect(f.original).toEqual(before);
    expect(f.volume.toJSON()).toEqual({ "/input.fixture": "original", "/output.fixture": "keep" });
  } finally { await f.engine.dispose(); }
});
