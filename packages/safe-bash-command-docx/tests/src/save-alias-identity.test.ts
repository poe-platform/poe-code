import { linkFusePath, mkdirFusePath, readFuseFile, removeFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it } from "vitest";
import * as api from "../../src/sdk.js";
import { saveFixture } from "../../../safe-bash-docx-engine/tests/fixtures/save-output.js";
import { paragraph, textContext, textFixture } from "../../../safe-bash-docx-engine/tests/fixtures/text.js";

it.each((["document", "package", "styles"] as const).flatMap(owner => [true, false].map(dryRun => ({ owner, dryRun }))))("protects the admitted input inode after its pathname changes through $owner save, dry-run $dryRun", async ({ owner, dryRun }) => {
  const env = (await saveFixture()), original = await textFixture(paragraph("Original inlet record"));
  await writeFuseFile(env.backing, "/work/input", original);
  await linkFusePath(env.backing, "/work/input", "/work/alias");
  const input = { path: "/work/input", capability: env.vfs }, context = { ...textContext, vfs: env.vfs };
  const model = owner === "document" ? await api.Document(input, context)
    : owner === "package" ? await api.PackageView.open(input, context) : await api.openDocumentStyleModel(input, context);
  await removeFusePath(env.backing, input.path);
  await writeFuseFile(env.backing, input.path, new TextEncoder().encode("new owner of the input path"));
  await expect(model.save({ path: "/work/alias", capability: env.vfs }, { force: true, dryRun }))
    .rejects.toMatchObject({ code: "conflict", published: [] });
  expect((await env.bytes("/work/alias"))).toEqual(original);
  expect(new TextDecoder().decode(await readFuseFile(env.backing, input.path))).toBe("new owner of the input path");
  expect(env.fs.publish).not.toHaveBeenCalled();
});

it("protects admitted input aliases through shared extraction publication", async () => {
  const env = (await saveFixture()), original = await textFixture(paragraph("Extract source"));
  await writeFuseFile(env.backing, "/work/input", original);
  await linkFusePath(env.backing, "/work/input", "/work/alias");
  const input = { path: "/work/input", stat: await env.stat("/work/input") };
  await removeFusePath(env.backing, input.path); await writeFuseFile(env.backing, input.path, new TextEncoder().encode("replacement"));
  await expect(api.publishDocumentFiles([{ path: "/work/alias", bytes: new TextEncoder().encode("Extracted text") }], { input, force: true }, { ...textContext, filesystem: env.fs }))
    .rejects.toMatchObject({ code: "conflict", published: [] });
  expect((await env.bytes("/work/alias"))).toEqual(original);
  expect(env.fs.publish).not.toHaveBeenCalled();
});

it.each([true, false])("retains admitted alias protection in CLI publication with dry-run %s", async dryRun => {
  const env = (await saveFixture()), original = await textFixture(paragraph("CLI inlet record"));
  await writeFuseFile(env.backing, "/work/input", original);
  await linkFusePath(env.backing, "/work/input", "/work/alias");
  const lookup=env.fs.lookup.getMockImplementation()!;let replaced=false;
  env.fs.lookup.mockImplementation(async(...args)=>{
    if(new TextDecoder().decode(args[1])==='alias'&&!replaced){
      replaced=true;await removeFusePath(env.backing, '/work/input');
      await writeFuseFile(env.backing, '/work/input',new TextEncoder().encode('replacement during destination admission'));
    }
    return lookup(...args);
  });
  let stdout = "", stderr = "";
  const batch = { version: 1, operations: [{ operation: "model.document.Document.add_paragraph.call",
    receiver: { resultHandle: "document" }, arguments: { text: "Pending addition" } }] };
  const result = await api.createDocxInspectionCommandEngine({ limits: textContext.limits }).execute({
    args: ["batch", "/work/input", "--ops-json", JSON.stringify(batch), "--output", "/work/alias", "--force", "--json", ...(dryRun ? ["--dry-run"] : [])].map(s => new TextEncoder().encode(s)),
    cwd: "/work", signal: textContext.signal,
    filesystem: env.fs,
    stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  expect(result.exitCode, stderr).toBe(1);
  expect(JSON.parse(stdout)).toMatchObject({ ok: false, affected: 0, errors: [{ code: "conflict" }] });
  expect(replaced).toBe(true);
  expect(new TextDecoder().decode(await readFuseFile(env.backing, "/work/input"))).toBe("replacement during destination admission");
  expect((await env.bytes("/work/alias"))).toEqual(original);
  expect(env.fs.publish).not.toHaveBeenCalled();
});

it("does not equate inode numbers from different identity scopes", async () => {
  const env = (await saveFixture()), original = await textFixture(paragraph("Independent output"));
  await writeFuseFile(env.backing, "/work/input", original);
  const stat = await env.stat("/work/input");
  const archive = await api.readDocumentArchive(original, textContext);
  // The adapter proves the current entries distinct; an unrelated namespace can reuse inode numbers.
  const outputStat = await env.stat("/work/output");
  await api.publishDocumentArchive(archive, { input: { path: "/work/input", stat: { ...stat, ino: outputStat.ino!, dev: outputStat.dev!, identityDomain: {} } }, output: "/work/output", force: true },
    { ...textContext, filesystem: env.fs, encoding: { order: "input", compression: "store" } });
  expect((await api.Document((await env.bytes()))).paragraphs[0]!.text).toBe("Independent output");
  expect((await env.bytes("/work/input"))).toEqual(original);
});

it("refuses replacement when a retargeted input symlink lacks an admitted file identity", async () => {
  const env = (await saveFixture()), original = await textFixture(paragraph("Symlink source"));
  await writeFuseFile(env.backing, "/work/original", original);
  await writeFuseFile(env.backing, "/work/replacement", new TextEncoder().encode("unrelated target"));
  await symlinkFusePath(env.backing, "/work/original", "/work/input");
  const model = await api.Document({ path: "/work/input", capability: env.vfs }, { ...textContext, vfs: env.vfs });
  await removeFusePath(env.backing, "/work/input");
  await symlinkFusePath(env.backing, "/work/replacement", "/work/input");
  await expect(model.save({ path: "/work/original", capability: env.vfs }, { force: true }))
    .rejects.toMatchObject({ code: "unsupported-publication", published: [] });
  expect((await env.bytes("/work/original"))).toEqual(original);
  expect(new TextDecoder().decode(await readFuseFile(env.backing, "/work/input"))).toBe("unrelated target");
  expect(env.fs.publish).not.toHaveBeenCalled();
  // An exclusively created new entry cannot overwrite the original source alias.
  await model.save({ path: "/work/new", capability: env.vfs });
  expect((await api.Document((await env.bytes("/work/new")))).paragraphs[0]!.text).toBe("Symlink source");
});

it("retains conflict classification for a proven current symlink input alias", async () => {
  const env = (await saveFixture()), original = await textFixture(paragraph("Current symlink alias"));
  await writeFuseFile(env.backing, "/work/original", original);
  await symlinkFusePath(env.backing, "/work/original", "/work/input");
  const model = await api.Document({ path: "/work/input", capability: env.vfs }, { ...textContext, vfs: env.vfs });
  await expect(model.save({ path: "/work/original", capability: env.vfs }, { force: true }))
    .rejects.toMatchObject({ code: "conflict", published: [] });
  expect((await env.bytes("/work/original"))).toEqual(original);
  expect(env.fs.publish).not.toHaveBeenCalled();
});

it("refuses replacement without a scoped admitted input identity", async () => {
  const env = (await saveFixture()), original = await textFixture(paragraph("Unscoped source"));
  await writeFuseFile(env.backing, "/work/input", original);
  const lookup=env.fs.lookup.getMockImplementation()!;
  env.fs.lookup.mockImplementation(async(...args)=>{
    const result=await lookup(...args);
    if(new TextDecoder().decode(args[1])!=='input')return result;
    const {identityDomain:ignoredScope,...attr}=result.attr;return {...result,attr};
  });
  const model = await api.Document({ path: "/work/input", capability: env.vfs }, { ...textContext, vfs: env.vfs });
  // Identity becoming available later cannot authenticate the bytes already admitted.
  env.fs.lookup.mockImplementation(lookup);
  await expect(model.save({ path: "/work/output", capability: env.vfs }, { force: true }))
    .rejects.toMatchObject({ code: "unsupported-publication", published: [] });
  expect((await env.bytes("/work/input"))).toEqual(original);
  expect(new TextDecoder().decode(await readFuseFile(env.backing, "/work/output"))).toBe("previous");
  expect(env.fs.publish).not.toHaveBeenCalled();
});

it.each(["symlink", "directory"])("refuses a %s destination even with force", async kind => {
  const env = (await saveFixture()), original = await textFixture(paragraph("Entry types"));
  const model = await api.Document(original, { ...textContext, vfs: env.vfs });
  if (kind === "symlink") await symlinkFusePath(env.backing, "/work/output", "/work/target");
  else await mkdirFusePath(env.backing, "/work/target");
  await expect(model.save({ path: "/work/target", capability: env.vfs }, { force: true })).rejects.toMatchObject({ code: "conflict" });
  expect(new TextDecoder().decode(await readFuseFile(env.backing, "/work/output"))).toBe("previous");
  expect(env.fs.publish).not.toHaveBeenCalled();
});
