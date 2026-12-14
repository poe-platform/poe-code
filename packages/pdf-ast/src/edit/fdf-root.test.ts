import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { describe, expect, it } from "vitest";
import { PdfMemoryBudget } from "../memory-budget.js";
import { parseRetainedFdf } from "./retained-form-data-fdf.js";
import { PdfFileSource } from "../source.js";
import { parseFormDataBytes } from "./forms.js";
import { parseRetainedFormData } from "./retained-form-data.js";

const selected = '2 0 obj << /T (control) /V (SELECTED-633) >> endobj';
const orphan = '4 0 obj << /T (control) /V (ORPHAN-DO-NOT-IMPORT) >> endobj';
const catalog = '1 0 obj << /FDF << /Fields [2 0 R] >> >> endobj';
const cases = [
  { name: "selected field only", body: `${catalog} ${selected}`, expected: [["control", ["SELECTED-633"]]] },
  { name: "orphan after field", body: `${catalog} ${selected} ${orphan}`, expected: [["control", ["SELECTED-633"]]] },
  { name: "orphan before field", body: `${catalog} ${orphan} ${selected}`, expected: [["control", ["SELECTED-633"]]] },
  { name: "empty Fields", body: `1 0 obj << /FDF << /Fields [] >> >> endobj ${orphan}`, expected: [] },
  { name: "unselected catalog", body: `${catalog} ${selected} 3 0 obj << /FDF << /Fields [4 0 R] >> >> endobj ${orphan}`, expected: [["control", ["SELECTED-633"]]] },
  { name: "last trailer", body: `3 0 obj << /FDF << /Fields [4 0 R] >> >> endobj ${orphan} trailer << /Root 3 0 R >> ${catalog} ${selected}`, expected: [["control", ["SELECTED-633"]]] },
  { name: "direct root and nested fields", body: `${orphan}`, root: '<< /FDF << /Fields [<< /Kids [<< /T (child) /V (a\\(b\\)\\\\c) >>] /T (parent) >>] >> >>', expected: [["parent.child", ["a(b)\\c"]]] },
  { name: "indirect containers and generation", body: `1 0 obj << /FDF 3 7 R >> endobj 3 0 obj << /Fields [4 0 R] >> endobj ${orphan} 3 7 obj << /Fields 5 0 R >> endobj 5 0 obj [2 0 R] endobj 2 0 obj << /Kids 6 0 R /T (parent) >> endobj 6 0 obj [7 0 R] endobj 7 0 obj << /T <FEFF006300680069006C0064> /V <FEFF006500E9> >> endobj`, expected: [["parent.child", ["eé"]]] },
  { name: "unrelated nested dictionaries", body: `${catalog} 2 0 obj << /T (control) /V (SELECTED-633) /Other << /T (orphan) /V (bad) >> >> endobj`, expected: [["control", ["SELECTED-633"]]] },
  { name: "cycle and duplicate references", body: `${catalog} 2 0 obj << /Kids [2 0 R 3 0 R 3 0 R] /T (parent) >> endobj 3 0 obj << /T (child) /V (ok) >> endobj`, expected: [["parent.child", ["ok"]]] },
  { name: "direct and indirect fields in array order", body: '1 0 obj << /FDF << /Fields [2 0 R << /T (control) /V (last) >>] >> >> endobj 2 0 obj << /T (control) /V (first) >> endobj', expected: [["control", ["last"]]] },
  { name: "missing selected root", body: `${catalog} ${selected}`, root: "99 0 R", expected: [] },
  { name: "missing selected Fields", body: `1 0 obj << /FDF << /Other << /T (control) /V (bad) >> >> >> endobj ${orphan}`, expected: [] },
];

for (const route of ["buffered", "retained"]) describe(`${route} FDF root reachability`, () => {
  it.each(cases)("$name", async ({ body, root = "1 0 R", expected }) => {
    const bytes = new TextEncoder().encode(`%FDF-1.2\n${body}\ntrailer << /Root ${root} >>\n%%EOF`);
    const original = bytes.slice();
    if (route === "buffered") expect([...parseFormDataBytes(bytes)]).toEqual(expected);
    else {
      const fs = createMemoryFuseFileSystem();
      await mkdirFusePath(fs, "/scratch");
      await writeFuseFile(fs, "/input", bytes);
      const source = await PdfFileSource.open(fs, "/input", { chunkBytes: 7 });
      try {
        const rows = [];
        for await (const row of parseRetainedFormData(source, { fs, directory: "/scratch" })) rows.push([row.name, row.value]);
        expect(rows).toEqual(expected);
      } finally { await source.close(); }
      expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
      expect(await readFuseFile(fs, "/input")).toEqual(original);
    }
    expect(bytes).toEqual(original);
  });
});

it("walks deeply nested direct Kids without recursive calls", () => {
  const depth = 4096;
  const bytes = new TextEncoder().encode(`%FDF-1.2\n1 0 obj << /FDF << /Fields [${'<< /Kids ['.repeat(depth)}<< /T (leaf) /V (ok) >>${'] >>'.repeat(depth)}] >> >> endobj trailer << /Root 1 0 R >>`);
  expect([...parseFormDataBytes(bytes)]).toEqual([["leaf", ["ok"]]]);
});

it.each(["complete", "cancel", "memory-limit"])("releases bounded retained graph storage after %s", async mode => {
  const depth = 128;
  const bytes = new TextEncoder().encode(`%FDF-1.2\n1 0 obj << /FDF << /Fields [${'<< /Kids ['.repeat(depth)}<< /T (first) /V (ok) >> << /T (second) /V (ok) >>${'] >>'.repeat(depth)}] >> >> endobj ${Array.from({ length: 16 }, (_, i) => `${i + 2} 0 obj << >> endobj`).join(" ")} trailer << /Root 1 0 R >>`);
  const fs = createMemoryFuseFileSystem(), memoryBudget = new PdfMemoryBudget(mode === "memory-limit" ? 1 : 1024 * 1024);
  await mkdirFusePath(fs, "/scratch");
  await writeFuseFile(fs, "/input", bytes);
  const source = await PdfFileSource.open(fs, "/input", { chunkBytes: 7 });
  const controller = new AbortController(), reason = new Error("cancel FDF graph"), rows: Array<[string, string | boolean | string[]]> = [];
  try {
    const parsing = parseRetainedFdf(source, { fs, directory: "/scratch", memoryBudget }, async (name, value) => {
      rows.push([name, value]);
      if (mode === "cancel") controller.abort(reason);
    }, controller.signal);
    if (mode === "cancel") await expect(parsing).rejects.toBe(reason);
    else if (mode === "memory-limit") await expect(parsing).rejects.toThrow("memory");
    else { await parsing; expect(rows).toEqual([["first", ["ok"]], ["second", ["ok"]]]); }
  } finally { await source.close(); }
  expect(memoryBudget.liveBytes).toBe(0);
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});
