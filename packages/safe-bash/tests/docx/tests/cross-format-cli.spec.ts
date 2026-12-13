import {
  createMemoryFuseFileSystem, statFusePath, writeFuseFile,
} from "@poe-code/safe-fs/core";
import { beforeAll, afterAll, describe, expect, it, vi, onTestFinished } from "vitest";
import { Volume } from "memfs";
import { Shell } from "@poe-platform/safe-bash";
import { docxCommands } from "@poe-platform/safe-bash/commands/docx";
import { pptxCommands } from "@poe-platform/safe-bash/commands/pptx";
import { createPresentation, createPptxCommandEngine } from "safe-bash-pptx-engine";
import { createDocumentArchive, writeDocumentArchive, createDocxInspectionCommandEngine, insertDocumentImage, openDocumentLocations } from "safe-bash-command-docx/sdk";

import { rasterPng } from "../engine-fixtures/fixtures/raster.js";

const encoder = new TextEncoder();
const limits = { maxArchiveBytes: 65536, maxEntryBytes: 16384, maxTotalBytes: 65536, maxMembers: 32, maxPathBytes: 256, maxDepth: 32, maxExtraBytes: 1024, maxCommentBytes: 1024, maxRetainedBytes: 32000000, chunkSize: 1024 };
const context = {
  limits: { maxBytes: 65536, maxReads: 1000, chunkBytes: 1024 },
  archiveLimits: { maxArchiveBytes: 65536, maxEntryBytes: 16384, maxTotalBytes: 65536, maxMembers: 32, maxPathBytes: 256, maxDepth: 32, maxPaxBytes: 1024, maxTextBytes: 16384, chunkSize: 1024 },
  xmlLimits: { maxBytes: 16384, maxNodes: 1000, maxDepth: 32 },
  relationshipLimits: { maxBytes: 16384, maxParts: 32, maxRelationships: 64 }
};
beforeAll(() => {
  const timer = globalThis.setTimeout;
  vi.spyOn(globalThis, "setTimeout").mockImplementation(((callback: () => void, delay?: number) =>
    delay === 0 ? setImmediate(callback) : timer(callback, delay)) as typeof setTimeout);
});
afterAll(() => vi.restoreAllMocks());

it.each(["images.add", "images.set", "equations.add"])("accepts backend filesystem metadata in %s input identities", async operation => {
  const f = await fixture("docx", operation === "images.set");
  try {
    expect(await statFusePath(f.fs, f.input)).toMatchObject({ filesystemType: "memory", changeVersion: expect.any(BigInt) });
    const locations = await openDocumentLocations(new Uint8Array(f.volume.readFileSync(f.input) as Buffer), { limits, signal: new AbortController().signal });
    const selection = locations.at("paragraph", 1).token;
    const fragment = '<m:oMath xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><m:r><m:t>x</m:t></m:r></m:oMath>';
    f.volume.writeFileSync("/fragment.xml", fragment);
    await writeFuseFile(f.fs, "/fragment.xml", encoder.encode(fragment));
    f.volume.writeFileSync("/pixel.png", rasterPng());
    await writeFuseFile(f.fs, "/pixel.png", rasterPng());
    for (const publish of f.publications) publish.mockClear();
    const commands: Record<string, string> = {
      "images.add": "images add /left.docx --paragraph 1 --file /pixel.png",
      "images.set": "images set /left.docx --image 1 --alt metadata",
      "equations.add": `equations add /left.docx --select '${selection}' --file /fragment.xml`,
    };
    const result = await f.run(`${commands[operation]} --dry-run --json`);
    expect(result.exitCode, result.stderr + result.stdout).toBe(0);
    expect(envelope(result.stdout, operation, true).affected).toBe(1);
    for (const publish of f.publications) expect(publish).not.toHaveBeenCalled();
  } finally { await f.shell.dispose(); }
});

async function fixture(format: "docx" | "pptx", withImage = false) {
  const volume = Volume.fromJSON({});
  let bytes: Uint8Array;
  if (format === "docx") {
    const archive = await createDocumentArchive({ content: { version: 1, blocks: [{ kind: "paragraph", text: "Harbor survey" }] } }, { limits, signal: new AbortController().signal });
    const chunks: Uint8Array[] = [];
    await writeDocumentArchive(archive, { async write(chunk) { chunks.push(new Uint8Array(chunk)); } }, { order: "name", compression: "store" }, { limits, signal: new AbortController().signal });
    bytes = new Uint8Array(Buffer.concat(chunks));
  } else bytes = await createPresentation({ slides: [{ shapes: [{ name: "Caption", x: 0, y: 0, width: 100, height: 100, text: "Harbor survey" }] }] }, context);
  if (withImage) {
    const chunks: Uint8Array[] = [];
    await insertDocumentImage(bytes, { operation: "images.add", options: { paragraph: 1, file: { kind: "bytes", base64: Buffer.from(rasterPng()).toString("base64") }, output: "-" } },
      { limits, signal: new AbortController().signal, encoding: { order: "input", compression: "store" }, stdout: { async write(chunk) { chunks.push(new Uint8Array(chunk)); } } });
    bytes = new Uint8Array(Buffer.concat(chunks));
  }
  volume.writeFileSync(`/left.${format}`, bytes);
  volume.writeFileSync(`/bad.${format}`, "Invalid original input");
  volume.writeFileSync(`/oversize.${format}`, new Uint8Array(limits.maxArchiveBytes + 1));
  const backing = createMemoryFuseFileSystem();
  onTestFinished(() => backing.destroy());
  for (const path of volume.readdirSync("/") as string[]) await writeFuseFile(backing, `/${path}`, new Uint8Array(volume.readFileSync(`/${path}`) as Buffer));
  const core = { ...backing };
  const publications = [vi.spyOn(core, "write"), vi.spyOn(core, "create"), vi.spyOn(core, "publish")];
  const fs = core;
  const shell = new Shell({ fs: core }).use(format === "docx"
    ? docxCommands({ engine: createDocxInspectionCommandEngine({ limits }) })
    : pptxCommands({ engine: createPptxCommandEngine({ context, maxArgumentBytes: 65536, maxOutputBytes: 32000000 }) }));
  return { shell, volume, publications, fs, input: `/left.${format}`, bad: `/bad.${format}`,
    run: (command: string, signal?: AbortSignal) => shell.exec(`${format} ${command}`, signal ? { signal } : {}) };
}

function envelope(stdout: string, operation: string, ok: boolean) {
  const value = JSON.parse(stdout);
  expect(Object.keys(value).sort()).toEqual(["version", "operation", "ok", "data", "warnings", "errors", "affected", "locations"].sort());
  expect(value).toMatchObject({ version: 1, operation, ok, warnings: expect.any(Array), errors: expect.any(Array), affected: expect.any(Number), locations: expect.any(Array) });
  if (!ok) expect(value).toMatchObject({ data: null, affected: 0, errors: [expect.objectContaining({ code: expect.any(String), message: expect.any(String) })] });
  return value;
}

describe.each(["docx", "pptx"] as const)("%s common public adapter", format => {
  it("uses common paths and read envelopes", async () => {
    const f = await fixture(format);
    try {
      for (const path of ["inspect", "text"]) {
        const result = await f.run(`${path} ${f.input} --json`);
        expect(result.exitCode, `${path}: ${result.stderr} ${result.stdout}`).toBe(0);
        expect(envelope(result.stdout, path === "text" ? "text.get" : path, true).affected).toBe(0);
      }
      const help = await f.run("help --json");
      expect(help.exitCode, help.stderr).toBe(0);
      envelope(help.stdout, "help", true);
    } finally { await f.shell.dispose(); }
  });
  it("uses ordinary document, usage and I/O statuses", async () => {
    const f = await fixture(format);
    try {
      for (const [command, status] of [[`inspect ${f.bad}`, 1], [`inspect ${f.input} --unknown`, 2], [`inspect /missing.${format}`, 3], [`inspect /oversize.${format}`, 4]] as const) {
        const result = await f.run(`${command} --json`);
        expect(result.exitCode, result.stderr).toBe(status);
        envelope(result.stdout, "inspect", false);
      }
    } finally { await f.shell.dispose(); }
  });
  it("publishes pure package stdout with both output spellings", async () => {
    const f = await fixture(format);
    try {
      for (const output of ["--output", "-o"]) {
        const result = await f.run(`text replace ${f.input} --find Harbor --with Coastal --first ${output} -`);
        expect(result.exitCode, result.stderr).toBe(0);
        expect([...result.stdoutBytes.slice(0, 4)]).toEqual([80, 75, 3, 4]);
        const text = await f.shell.exec(`${format} text - --json`, { stdin: result.stdoutBytes });
        expect(text.exitCode, text.stderr).toBe(0);
        expect(envelope(text.stdout, "text.get", true).data.text).toContain("Coastal survey");
      }
    } finally { await f.shell.dispose(); }
  });
});
