import { readArchive } from "safe-bash-docx-engine/archive";
import { readFileSync } from "node:fs";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";
import { Volume } from "memfs";
import { createDocxInspectionCommandEngine, getDocxDiscovery, parseDocxArguments } from "../../src/sdk.js";
import { textContext, textFixture, paragraph } from "../engine-fixtures/fixtures/text.js";
import { readPackage, assertPackageLinks, snapshotParts } from "../engine-fixtures/assertions.js";

const context = { ...textContext, limits: { ...textContext.limits, maxExtraBytes: 1024 } };

async function run(args: string[], template?: Uint8Array) {
  const volume = Volume.fromJSON({ "/content": JSON.stringify({ version: 1, blocks: [{ kind: "paragraph", text: "港湾 🌊" }] }), "/stdout": "", "/stderr": "", "/existing": "keep" });
  if (template) volume.writeFileSync("/template", template);
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  for (const name of volume.readdirSync("/") as string[])
    await writeFuseFile(fs, "/" + name, new Uint8Array(volume.readFileSync("/" + name) as Buffer));
  const result = await createDocxInspectionCommandEngine({ limits: context.limits }).execute({
    args: args.map(arg => new TextEncoder().encode(arg)), cwd: "/", signal: context.signal,
    filesystem: fs,
    stdin: { async *[Symbol.asyncIterator]() { yield new Uint8Array(volume.readFileSync("/content") as Buffer); } },
    stdout: { async write(bytes) { volume.appendFileSync("/stdout", bytes); } },
    stderr: { async write(bytes) { volume.appendFileSync("/stderr", bytes); } }
  });
  return { result, volume, fs };
}
it("creates binary stdout from inline, file and stdin content", async () => {
  let expected: ReturnType<typeof snapshotParts> | undefined;
  for (const flags of [["--content-json", '{"version":1,"blocks":[{"kind":"paragraph","text":"港湾 🌊"}]}'], ["--content-file", "/content"], ["--content-file", "-"]]) {
    const { result, volume } = await run(["create", "--kind", "dotx", "--dialect", "strict", ...flags, "-o", "-"]);
    expect(result.exitCode).toBe(0);
    const parts = readPackage(new Uint8Array(volume.readFileSync("/stdout") as Buffer));
    assertPackageLinks(parts);
    const snapshot = snapshotParts(parts);
    if (expected === undefined) {
      expect(snapshot).toMatchSnapshot();
      expected = snapshot;
    } else expect(snapshot).toEqual(expected);
    expect(volume.readFileSync("/stderr", "utf8")).toBe("");
  }
});
it("creates JSON dry-runs and preserves templates on kind conflicts", async () => {
  const result = await run(["create", "--content-file", "/content", "--dry-run", "--json"]);
  expect(result.result.exitCode).toBe(0);
  expect(JSON.parse(String(result.volume.readFileSync("/stdout", "utf8")))).toMatchObject({ operation: "create", ok: true, affected: 1, data: { changed: true, dryRun: true, output: null } });
  const template = await textFixture(paragraph("Template coast"));
  const conflict = await run(["create", "--template", "/template", "--kind", "dotx", "--output", "/existing", "--force", "--json"], template);
  expect(conflict.result.exitCode).toBe(1);
  expect(new TextDecoder().decode(await readFuseFile(conflict.fs, "/existing"))).toBe("keep");
  expect(await readFuseFile(conflict.fs, "/template")).toEqual(template);
});
it("discovers creation while retaining pending operations", () => {
  const discover = (...args: string[]) => getDocxDiscovery(parseDocxArguments(args.map(arg => new TextEncoder().encode(arg))))!;
  expect(discover("schema", "create").data).toMatchObject({ operations: [{ id: "create", support: "edit" }] });
  expect(discover("schema", "template", "apply").data).toMatchObject({ operations: [{ support: "edit", featureIds: ["F47"] }] });
  expect(discover("schema", "pack").data).toMatchObject({ operations: [{ support: "edit" }] });
  expect(discover("help", "create").human).toContain("append");
});

it.each(["points", "twips", "libreoffice"])("creates from a Strict %s template through CLI arguments", async name => {
  const template = new Uint8Array(readFileSync(new URL(`../../../safe-bash-docx-engine/tests/fixtures/strict-page-measures/${name}.docx`, import.meta.url)));
  const { result, volume, fs } = await run(["create", "--template", "/template", "--content-file", "/content", "-o", "/output"], template);
  expect(result.exitCode, String(volume.readFileSync("/stderr", "utf8"))).toBe(0);
  const before = new Map((await readArchive(template, context)).members.map(member => [member.name, member.bytes]));
  const after = readPackage(await readFuseFile(fs, "/output"));
  for (const [part, bytes] of before) if (part !== "word/document.xml") expect(after.get(part)).toEqual(bytes);
  const source = new TextDecoder().decode(before.get("word/document.xml"));
  const xml = new TextDecoder().decode(after.get("word/document.xml"));
  const sectionStart = source.indexOf("<w:sectPr");
  expect(xml.startsWith(source.slice(0, sectionStart))).toBe(true);
  expect(xml.endsWith(source.slice(sectionStart))).toBe(true);
  expect(xml).toContain("港湾 🌊");
  expect(await readFuseFile(fs, "/template")).toEqual(template);
});

it.each(["612px", "9007199254740992pt"])("does not publish invalid template geometry %s through the CLI", async measure => {
  const template = await textFixture(paragraph("Original note") + `<w:sectPr><w:pgSz w:w="${measure}" w:h="792pt"/></w:sectPr>`, {}, true);
  const { result, fs } = await run(["create", "--template", "/template", "--content-file", "/content", "-o", "/existing", "--force"], template);
  expect(result.exitCode).not.toBe(0);
  expect(new TextDecoder().decode(await readFuseFile(fs, "/existing"))).toBe("keep");
  expect(await readFuseFile(fs, "/template")).toEqual(template);
});
