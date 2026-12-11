import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, createQuotaFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfFileSource } from "../source.js";
import { PdfRetainedDocument } from "../retained-document.js";

async function extract(name: string, mode: "raw" | "layout" = "layout") {
  const backing = createMemoryFuseFileSystem();
  const fs = createQuotaFuseFileSystem(backing, { maxOpenFiles: 32, maxFileBytes: 50 * 1024 * 1024 });
  await mkdirFusePath(fs, "/scratch");
  await writeFuseFile(fs, "/input", readFileSync(new URL(`../fixtures/${name}.pdf`, import.meta.url)));
  let peak = 0, writes = 0;
  const write = fs.write!.bind(fs);
  fs.write = async (...args) => {
    const count = await write(...args);
    peak = Math.max(peak, Number(args[2]) + count); writes += count;
    return count;
  };
  const source = await PdfFileSource.open(fs, "/input");
  const storage = { fs, directory: "/scratch" };
  const document = await PdfRetainedDocument.open(source, storage);
  try {
    const page = (await document.pages().next()).value!;
    let text = "";
    const stream = mode === "raw" ? page.streamRawText(storage) : page.streamLayoutText(storage);
    for await (const chunk of stream) text += new TextDecoder().decode(chunk);
    return { text, peak, writes };
  } finally {
    await document.close(); await source.close();
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
    await fs.destroy(); await backing.destroy();
  }
}

it("extracts repeated painted glyphs within the existing quota and text-sized backing", async () => {
  const small = await extract("text-outlines-1000");
  const large = await extract("text-outlines-7000");
  const invisible = await extract("text-outlines-7000-invisible");
  expect(small.text.split("A")).toHaveLength(1001);
  expect(large.text.split("A")).toHaveLength(7001);
  expect(large.text).toBe(invisible.text);
  expect(small.peak).toBeLessThan(1000 * 1024);
  expect(large.peak).toBeLessThan(7000 * 1024);
  expect(large.peak).toBeLessThanOrEqual(invisible.peak * 1.1);
  expect(large.writes).toBeLessThan(invisible.writes * 1.1);
});

it.each(["raw", "layout"] as const)("extracts the real IRS page within the existing quota (%s)", async mode => {
  const result = await extract("irs-p17-2025-page72", mode);
  expect(createHash("sha256").update(result.text).digest("hex")).toBe(mode === "raw"
    ? "0063421aae007796cbaeed7ba48aa6ff29c3265de9d8ebaf24d62f1999eab8f7"
    : "d01e42cde42c6fe4f330a6b90c61cc3dc45cd111d1ed010fe83b5ff9907c4080");
  expect(result.peak).toBeLessThan(10 * 1024 * 1024);
});
