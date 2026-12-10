import { describe, expect, it, vi } from "vitest";
import { Volume } from "memfs";
import { Shell } from "@poe-platform/safe-bash";
import { createMemoryFuseFileSystem, linkFusePath, mkdirFusePath, readFuseDirectory, readFuseFile, removeFusePath, statFusePath, writeFuseFile, createMountFuseFileSystem, createReadOnlyFuseFileSystem } from "@poe-code/safe-fs/core";

import { CancellationError, DocumentBudget, createDocument, createDocumentArchive, publishDocumentArchive, publishDocumentFiles, type ArchiveContext } from "./index.js";
import { readPackage, assertPackageLinks } from "../tests/assertions.js";
import { assertDocumentEditable, comparePublicationIdentity } from "./publication.js";
import { archiveSettings, readArchive } from "./archive.js";
import { textContext, textFixture, w } from "../tests/fixtures/text.js";

it("preserves explicit input comparison through the shell filesystem scope", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", new Uint8Array([1]));
  await writeFuseFile(fs, "/output", new Uint8Array([2]));
  let comparison: Promise<unknown> | undefined;
  const shell = new Shell({ fs:fs }).use({ name: "publication-comparison", setup(host) {
    host.commands.register({ name: "compare", async execute(context) {
      comparison = Promise.all([statFusePath(context.fs,"/output"),statFusePath(context.fs,"/input")]).then(([left,right])=>comparePublicationIdentity(left,right));
      await comparison.catch(() => {});
      return { exitCode: 0 };
    } });
  } });
  try {
    await shell.exec("compare");
    await expect(comparison).resolves.toBe("distinct");
  } finally { await shell.dispose(); }
});

it("keeps publication lock guards default-closed while admitting only verified unchanged control owners", async () => {
  const body = '<w:p><w:sdt><w:sdtPr><w:text/><w:lock w:val="contentLocked"/></w:sdtPr><w:sdtContent><w:r><w:t>Keep</w:t></w:r></w:sdtContent></w:sdt></w:p>';
  const archive = await readArchive(await textFixture(body), textContext);
  expect(() => assertDocumentEditable(archive, archiveSettings(textContext))).toThrow("Protected");
  expect(() => assertDocumentEditable(archive, archiveSettings(textContext), archive)).not.toThrow();
  const changed = { ...archive, members: archive.members.map(member => member.name === "word/document.xml" ? { ...member, bytes: new TextEncoder().encode(new TextDecoder().decode(member.bytes).split("Keep").join("Changed")) } : member) };
  expect(() => assertDocumentEditable(changed, archiveSettings(textContext), archive)).toThrow("Protected");
});
it("refuses unchanged locked controls whose inherited XML semantics changed", async () => {
  const body = '<w:p xml:lang="ar"><w:sdt><w:sdtPr><w:text/><w:lock w:val="contentLocked"/></w:sdtPr><w:sdtContent><w:r><w:t>Keep</w:t></w:r></w:sdtContent></w:sdt></w:p>';
  const archive = await readArchive(await textFixture(body), textContext);
  const changed = { ...archive, members: archive.members.map(member => member.name === "word/document.xml" ? { ...member, bytes: new TextEncoder().encode(new TextDecoder().decode(member.bytes).split('xml:lang="ar"').join('xml:lang="en"')) } : member) };
  expect(() => assertDocumentEditable(changed, archiveSettings(textContext), archive)).toThrow("Protected");
});

it("refuses stripping baseline document protection", async () => {
  const original = await readArchive(await textFixture('<w:p><w:r><w:t>ordinary</w:t></w:r></w:p>', { settings: { kind: "settings", xml: `<w:settings xmlns:w="${w}"><w:writeProtection/></w:settings>` } }), textContext);
  const candidate = { ...original, members: original.members.filter(member => member.name !== "word/settings.xml" && member.name !== "word/_rels/document.xml.rels").map(member => member.name === "[Content_Types].xml" ? { ...member, bytes: new TextEncoder().encode(new TextDecoder().decode(member.bytes).replace('<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>', "")) } : member) };
  expect(() => assertDocumentEditable(candidate, archiveSettings(textContext), original)).toThrow("Protected");
});

const context = (): ArchiveContext => ({ signal: new AbortController().signal, limits: {
  maxArchiveBytes: 65536, maxEntryBytes: 32768, maxTotalBytes: 65536, maxMembers: 100,
  maxPathBytes: 256, maxDepth: 16, maxExtraBytes: 0, maxCommentBytes: 0,
  maxRetainedBytes: 16 * 1024 * 1024, chunkSize: 512
} });
const encoding = { order: "name", compression: "store" } as const;
async function fixture() {
  const memory = createMemoryFuseFileSystem();
  await mkdirFusePath(memory, "/work");
  await writeFuseFile(memory, "/work/input", new TextEncoder().encode("source"));
  await writeFuseFile(memory, "/work/old", new TextEncoder().encode("original"));
  const fs = memory;
  fs.publish = vi.fn(fs.publish!.bind(fs));
  fs.forget = vi.fn(fs.forget.bind(fs));
  return { fs, memory, stat: (path: string) => statFusePath(fs,path,{followFinal:false}) };
}
async function run(options: Parameters<typeof publishDocumentArchive>[1], env?: Awaited<ReturnType<typeof fixture>>) {
  env ??= await fixture();
  const ctx = context();
  const archive = await createDocumentArchive({}, ctx);
  return publishDocumentArchive(archive, options, { ...ctx, filesystem: env.fs, encoding });
}

describe("document publication", () => {
  it("creates through the SDK with conflict preservation, force and owned output intent", async () => {
    const env = await fixture();
    const creation = { content: { version: 1, blocks: [{ kind: "paragraph", text: "Harbor ledger" }] } } as const;
    const contextForCreate = { ...context(), filesystem: env.fs, encoding };
    await expect(createDocument(creation, { output: "/work/old" }, contextForCreate)).rejects.toMatchObject({ code: "conflict" });
    expect(new TextDecoder().decode(await readFuseFile(env.memory, "/work/old"))).toBe("original");
    const publication = { output: "/work/new" };
    const pending = createDocument(creation, publication, contextForCreate);
    publication.output = "/work/wrong";
    await pending;
    const parts = readPackage(new Uint8Array((await readFuseFile(env.memory, "/work/new")) as Buffer));
    assertPackageLinks(parts);
    expect(new TextDecoder().decode(parts.get("word/document.xml"))).toContain("Harbor ledger");
    const input = { path: "/work/new", stat: await env.stat("/work/new") };
    await expect(createDocument({ template: new Uint8Array((await readFuseFile(env.memory, input.path)) as Buffer) }, { input, output: input.path, force: true }, contextForCreate)).rejects.toMatchObject({ code: "conflict" });
    await createDocument(creation, { output: "/work/old", force: true }, contextForCreate);
    expect(new TextDecoder().decode(await readFuseFile(env.memory, "/work/input"))).toBe("source");
  });
  it.each([false, true])("rejects force for binary stdout with dry-run %s", async dryRun => {
    const env = await fixture(); const ctx = context();
    const archive = await createDocumentArchive({}, ctx);
    const stdout = { write: vi.fn(async (bytes: Uint8Array) => { await writeFuseFile(env.memory, "/stdout",bytes); }) };
    await expect(publishDocumentArchive(archive, { output: "-", force: true, dryRun }, { ...ctx, filesystem: env.fs, encoding, stdout }))
      .rejects.toMatchObject({ code: "usage" });
    expect(stdout.write).not.toHaveBeenCalled();
    expect(Object.fromEntries(await Promise.all(['/work/input','/work/old'].map(async path=>[path,new TextDecoder().decode(await readFuseFile(env.memory, path))])))).toEqual({ "/work/input": "source", "/work/old": "original" });
  });
  it.each([{}, { output: "/work/new", inPlace: true }, { force: true }, { inPlace: true }, { output: "-", json: true }])("rejects invalid intent %j", async options => {
    await expect(run(options)).rejects.toMatchObject({ code: "usage" });
  });
  it("requires output for creation but permits destination-free dry runs", async () => {
    await expect(run({ creation: true })).rejects.toMatchObject({ code: "usage" });
    expect(await run({ dryRun: true })).toMatchObject({ published: [] });
  });
  it("publishes an exclusively created validated package", async () => {
    const env = await fixture();
    const result = await run({ output: "/work/new" }, env);
    expect(result.published).toEqual([{ path: "/work/new", bytes: Number((await statFusePath(env.memory, "/work/new")).size) }]);
    expect(new TextDecoder().decode(await readFuseFile(env.memory, "/work/new")).slice(0, 2)).toBe("PK");
    expect((await readFuseDirectory(env.memory, "/work")).map(entry=>new TextDecoder().decode(entry.name)).sort()).toEqual(["input", "new", "old"]);
  });
  it("requires force for existing output and preserves it on invalid archive", async () => {
    const env = await fixture();
    await expect(run({ output: "/work/old" }, env)).rejects.toMatchObject({ code: "conflict" });
    await expect(publishDocumentArchive({ members: [], comment: new Uint8Array() }, { output: "/work/old", force: true }, { ...context(), filesystem: env.fs, encoding })).rejects.toBeDefined();
    expect(new TextDecoder().decode(await readFuseFile(env.memory, "/work/old"))).toBe("original");
    await run({ output: "/work/old", force: true }, env);
    expect(new TextDecoder().decode(await readFuseFile(env.memory, "/work/input"))).toBe("source");
  });
  it("refuses same and unknown input aliases even with force", async () => {
    const env = await fixture();
    const input = { path: "/work/input", stat: await env.stat("/work/input") };
    await linkFusePath(env.memory, input.path,"/work/alias");
    input.stat=await env.stat(input.path);
    await expect(run({ input, output: "/work/alias", force: true }, env)).rejects.toMatchObject({ code: "conflict" });
    const {identityDomain:ignored,...unknown}=await env.stat(input.path);input.stat=unknown;
    await expect(run({ input, output: "/work/old", force: true }, env)).rejects.toMatchObject({ code: "unsupported-publication" });
  });
  it("uses the admitted input snapshot for in-place replacement", async () => {
    const env = await fixture();
    const input = { path: "/work/input", stat: await env.stat("/work/input") };
    await removeFusePath(env.memory, input.path); await writeFuseFile(env.memory, input.path,new TextEncoder().encode("changed"));
    await expect(run({ input, inPlace: true }, env)).rejects.toMatchObject({ code: "conflict", published: [] });
    expect(new TextDecoder().decode(await readFuseFile(env.memory, input.path))).toBe("changed");
    await run({ input: { path: input.path, stat: await env.stat(input.path) }, inPlace: true }, env);
  });
  it("checks native destination write permission in dry-run too", async () => {
    const env = await fixture();
    vi.spyOn(env.fs,'access').mockRejectedValue(Object.assign(new Error('readonly'),{code:'EROFS'}));
    await expect(run({ output: "/work/new", dryRun: true }, env)).rejects.toMatchObject({ code: "permission" });
    expect(env.fs.publish).not.toHaveBeenCalled();
  });
  it("refuses an adapter advertising staging without its methods", async () => {
    const env = await fixture(); delete env.fs.publish;
    await expect(run({ output: "/work/new" }, env)).rejects.toMatchObject({ code: "unsupported-publication" });
  });
  it("preserves a raced output and cleans only owned staging", async () => {
    const env = await fixture(); const publish = vi.mocked(env.fs.publish!).getMockImplementation()!;
    vi.mocked(env.fs.publish!).mockImplementation(async (...args) => {
      await writeFuseFile(env.memory, "/work/new",new TextEncoder().encode("winner")); return publish(...args);
    });
    await expect(run({ output: "/work/new" }, env)).rejects.toMatchObject({ code: "conflict", published: [] });
    expect(new TextDecoder().decode(await readFuseFile(env.memory, "/work/new"))).toBe("winner");
    expect((await readFuseDirectory(env.memory, "/work")).map(entry=>new TextDecoder().decode(entry.name)).sort()).toEqual(["input", "new", "old"]);
  });
  it("reports uncertain stdout effects after a transport failure", async () => {
    const env = await fixture(); const ctx = context();
    const archive = await createDocumentArchive({}, ctx);
    const stdout = { write: vi.fn(async (bytes: Uint8Array) => { await writeFuseFile(env.memory, "/stdout",bytes.subarray(0, 3)); throw new Error("broken pipe"); }) };
    await expect(publishDocumentArchive(archive, { output: "-" }, { ...ctx, filesystem: env.fs, encoding, stdout }))
      .rejects.toMatchObject({ code: "sink-failure", stdoutMayBePartial: true });
    expect((await statFusePath(env.memory, "/stdout")).size).toBe(3n);
  });
  it("requires partial extraction intent and reports exactly completed files", async () => {
    const env = await fixture();
    const files = [{ path: "/work/a", bytes: Uint8Array.of(1) }, { path: "/work/b", bytes: Uint8Array.of(2) }];
    await expect(publishDocumentFiles(files, {}, { ...context(), filesystem: env.fs })).rejects.toMatchObject({ code: "unsupported-publication" });
    const publish = vi.mocked(env.fs.publish!).getMockImplementation()!;
    vi.mocked(env.fs.publish!).mockImplementation(async (...args) => { if (new TextDecoder().decode(args[1]) === "b") throw new Error("offline"); return publish(...args); });
    await expect(publishDocumentFiles(files, { allowPartialOutput: true }, { ...context(), filesystem: env.fs }))
      .rejects.toMatchObject({ code: "sink-failure", published: [{ path: "/work/a", bytes: 1 }] });
  });
  it("owns archive bytes and publication intent before awaited capability queries", async () => {
    const env = await fixture(); const ctx = context(); const archive = await createDocumentArchive({}, ctx);
    const options = { output: "/work/new" };
    const pending = publishDocumentArchive(archive, options, { ...ctx, filesystem: env.fs, encoding });
    options.output = "/work/input";
    for (const member of archive.members) member.bytes.fill(0);
    await pending;
    expect(new TextDecoder().decode(await readFuseFile(env.memory, "/work/new")).slice(0, 2)).toBe("PK");
    expect(new TextDecoder().decode(await readFuseFile(env.memory, "/work/input"))).toBe("source");
  });
  it("validates stale in-place snapshots even without publication", async () => {
    const env = await fixture();
    const input = { path: "/work/input", stat: await env.stat("/work/input") };
    await writeFuseFile(env.memory, input.path,new TextEncoder().encode("new source contents"));
    await expect(run({ input, inPlace: true, dryRun: true }, env)).rejects.toMatchObject({ code: "conflict" });
    expect(env.fs.publish).not.toHaveBeenCalled();
  });
  it("uses actual mount and read-only wrappers over memfs", async () => {
    const env = await fixture();
    const mounted = createMountFuseFileSystem([{ path: "/", core: env.memory, readOnly: false }, { path: "/readonly", core: createReadOnlyFuseFileSystem(env.memory), readOnly: false }]);
    await expect(run({ output: "/readonly/work/new", dryRun: true }, { ...env, fs: mounted })).rejects.toMatchObject({ code: "permission" });
    await run({ output: "/work/new" }, { ...env, fs: mounted });
    expect((await statFusePath(env.memory, "/work/new")).type).toBe("file");
  });
  it("reports committed files if cleanup fails and never rolls back output", async () => {
    const env = await fixture();
    let committed=false;const publish=vi.mocked(env.fs.publish!).getMockImplementation()!,forget=vi.mocked(env.fs.forget).getMockImplementation()!;
    vi.mocked(env.fs.publish!).mockImplementation(async(...args)=>{const receipt=await publish(...args);committed=true;return receipt;});
    vi.mocked(env.fs.forget).mockImplementation(async(...args)=>{await forget(...args);if(committed)throw new Error('cleanup unavailable');});
    await expect(run({ output: "/work/new" }, env)).rejects.toMatchObject({
      code: "sink-failure", published: [{ path: "/work/new", bytes: expect.any(Number) }]
    });
    vi.mocked(env.fs.forget).mockImplementation(forget);
    expect((await statFusePath(env.memory, "/work/new")).type).toBe("file");
  });
  it("preserves committed receipts when cancellation follows publication", async () => {
    const env = await fixture(); const controller = new AbortController();
    const publish = vi.mocked(env.fs.publish!).getMockImplementation()!;
    vi.mocked(env.fs.publish!).mockImplementation(async (...args) => { const receipt=await publish(...args); controller.abort();return receipt; });
    const ctx = { ...context(), signal: controller.signal };
    const archive = await createDocumentArchive({}, ctx);
    expect(await publishDocumentArchive(archive, { output: "/work/new" }, { ...ctx, filesystem: env.fs, encoding })).toMatchObject({ published: [{ path: "/work/new" }] });
    expect(env.fs.forget).toHaveBeenCalled();
  });
  it("releases acquired targets on cancellation before publication", async () => {
    const env = await fixture(); const controller = new AbortController();
    const access=env.fs.access.bind(env.fs);
    vi.spyOn(env.fs,'access').mockImplementation(async(...args)=>{await access(...args);controller.abort();});
    const ctx = { ...context(), signal: controller.signal }; const archive = await createDocumentArchive({}, ctx);
    const pending = publishDocumentArchive(archive, { output: "/work/new" }, { ...ctx, filesystem: env.fs, encoding });
    await expect(pending).rejects.toMatchObject({ code: "cancelled", published: [] });
    await expect(pending).rejects.toBeInstanceOf(CancellationError);
    expect((await readFuseDirectory(env.memory, "/work")).map(entry=>new TextDecoder().decode(entry.name)).sort()).toEqual(["input", "old"]);
    expect(env.fs.publish).not.toHaveBeenCalled();
    await expect(publishDocumentArchive(archive, { output: "-" }, { ...ctx, encoding, stdout: { async write() {} } })).rejects.toBeInstanceOf(CancellationError);
  });
  it("preflights every extraction destination and bounds bytes before publication", async () => {
    const env = await fixture();
    await expect(publishDocumentFiles([{ path: "/work/a", bytes: Uint8Array.of(1) }, { path: "/work/old", bytes: Uint8Array.of(2) }], { allowPartialOutput: true }, { ...context(), filesystem: env.fs })).rejects.toMatchObject({ code: "conflict", published: [] });
    expect(env.fs.publish).not.toHaveBeenCalled();
    await expect(publishDocumentFiles([{ path: "/work/a", bytes: new Uint8Array(32769) }], {}, { ...context(), filesystem: env.fs })).rejects.toMatchObject({ code: "limit-exceeded" });
  });

  it("preserves staging budget errors without reporting a transport failure", async () => {
    const env = await fixture(); const ctx = context(); const archive = await createDocumentArchive({}, ctx);
    const baseline = new DocumentBudget({}, ctx.signal);
    await publishDocumentArchive(archive, { output: "/work/new" }, { ...ctx, filesystem: env.fs, encoding, budget: baseline });
    const budget = new DocumentBudget({ retainedBytes: baseline.usage.retainedBytes - 1 }, ctx.signal);
    await expect(publishDocumentArchive(archive, { output: "/work/old", force: true }, { ...ctx, filesystem: env.fs, encoding, budget }))
      .rejects.toMatchObject({ code: "limit-exceeded" });
    expect(new TextDecoder().decode(await readFuseFile(env.memory, "/work/old"))).toBe("original");
  });
  it.each(["documentProtection", "writeProtection", "lock"])("force cannot publish a package containing %s", async name => {
    const env = await fixture(); const ctx = context();
    const body = name === "lock" ? '<w:p><w:sdt><w:sdtPr><w:text/><w:lock w:val="contentLocked"/></w:sdtPr><w:sdtContent><w:r><w:t>Protected</w:t></w:r></w:sdtContent></w:sdt></w:p>' : '<w:p/>';
    const resources = name === "lock" ? {} : { settings: { kind: "settings", xml: `<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:${name} w:enforcement="1"/></w:settings>` } };
    const altered = await readArchive(await textFixture(body, resources), ctx);
    await expect(publishDocumentArchive(altered, { output: "/work/old", force: true }, { ...ctx, filesystem: env.fs, encoding })).rejects.toMatchObject({ code: "unsupported-edit" });
    expect(new TextDecoder().decode(await readFuseFile(env.memory, "/work/old"))).toBe("original");
  });

  it("owns extraction dry-run intent before asynchronous preflight", async () => {
    const env = await fixture(); const options = { dryRun: true };
    const pending = publishDocumentFiles([{ path: "/work/new", bytes: Uint8Array.of(1) }], options, { ...context(), filesystem: env.fs });
    options.dryRun = false;
    expect(await pending).toEqual({ published: [] });
    await expect(statFusePath(env.memory, "/work/new")).rejects.toMatchObject({code:"ENOENT"});
  });
  it("requires typed explicit publication flags", async () => {
    const env = await fixture();
    await expect(run({ output: "/work/old", force: "false" } as unknown as Parameters<typeof run>[0], env)).rejects.toMatchObject({ code: "usage" });
    await expect(publishDocumentFiles([{ path: "/work/a", bytes: Uint8Array.of(1) }, { path: "/work/b", bytes: Uint8Array.of(2) }], { allowPartialOutput: "false" } as unknown as Parameters<typeof publishDocumentFiles>[1], { ...context(), filesystem: env.fs })).rejects.toMatchObject({ code: "usage" });
    expect(new TextDecoder().decode(await readFuseFile(env.memory, "/work/old"))).toBe("original");
  });

});

it.each([
  '<w:lock w:val="unlocked"/>', '<w:documentProtection w:enforcement="1"/>',
  '<s:Signature xmlns:s="http://www.w3.org/2000/09/xmldsig#"/>', '<field Type="urn:original/digital-signature/value"/>',
])("preserves inert user-data spellings without treating them as package protection: %s", async payload => {
  const ctx = context(), source = await createDocumentArchive({}, ctx), metadata = new TextEncoder().encode(`<data xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${payload}</data>`);
  const archive = { ...source, members: [...source.members.map(member => member.name !== "[Content_Types].xml" ? member : { ...member, bytes: new TextEncoder().encode(new TextDecoder().decode(member.bytes).replace('</Types>', '<Override PartName="/data/item.xml" ContentType="application/xml"/></Types>')) }), { name: "data/item.xml", bytes: metadata, directory: false, modified: new Date("2025-01-01") }] };
  const env = await fixture(); await expect(publishDocumentArchive(archive, { output: "/work/new" }, { ...ctx, encoding, filesystem: env.fs })).resolves.toMatchObject({ published: [{ path: "/work/new" }] });
  const stored = readPackage(new Uint8Array((await readFuseFile(env.memory, "/work/new")) as Buffer)); expect(stored.get("data/item.xml")).toEqual(metadata);
});
it("preserves unofficial ancillary relationship spellings without treating them as signature roles", async () => {
  const archive = await readArchive(await textFixture('<w:p/>', { data: { kind: "header", xml: '<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p/></w:hdr>' } }), textContext), encode = (value: string) => new TextEncoder().encode(value);
  const members = archive.members.map(member => member.name !== "word/_rels/document.xml.rels" ? member : { ...member, bytes: encode(new TextDecoder().decode(member.bytes).replace('http://schemas.openxmlformats.org/officeDocument/2006/relationships/header', 'urn:original/digital-signature/metadata')) }), env = await fixture(), ctx = context();
  await expect(publishDocumentArchive({ ...archive, members }, { output: "/work/new" }, { ...ctx, encoding, filesystem: env.fs })).resolves.toMatchObject({ published: [{ path: "/work/new" }] });
});
it("preserves unrelated inert content types that contain signature-like words", async () => {
  const source = await createDocumentArchive({}, context()), encode = (value: string) => new TextEncoder().encode(value), members = [...source.members.map(member => member.name !== "[Content_Types].xml" ? member : { ...member, bytes: encode(new TextDecoder().decode(member.bytes).replace('</Types>', '<Override PartName="/payload/records.xml" ContentType="application/vnd.original.digital-signature-records+xml"/></Types>')) }), { name: "payload/records.xml", bytes: encode('<data/>'), directory: false, modified: new Date("2025-01-01") }];
  expect(() => assertDocumentEditable({ ...source, members }, archiveSettings(context()))).not.toThrow();
});

it("publishes authenticated compressed original bytes exactly for an unchanged archive", async () => {
  const { writeArchive } = await import("./archive-write.js"), fs = Volume.fromJSON({ "/compressed": "", "/output": "" });
  const archive = await readArchive(await textFixture('<w:p><w:r><w:t>Original compressed ledger</w:t></w:r></w:p>'), textContext);
  await writeArchive(archive, { async write(bytes) { fs.appendFileSync("/compressed", bytes); } }, { order: "input", compression: "deflate" }, textContext);
  const input = new Uint8Array(fs.readFileSync("/compressed") as Buffer), admitted = await readArchive(input, textContext);
  await publishDocumentArchive(admitted, { output: "-" }, { ...textContext, encoding, stdout: { async write(bytes) { fs.appendFileSync("/output", bytes); } } }, undefined, input);
  expect(new Uint8Array(fs.readFileSync("/output") as Buffer)).toEqual(input);
});
it.each(["bytes", "order", "comment", "directory", "date"])("refuses mismatched original-byte publication %s before any sink write", async field => {
  const input = await textFixture('<w:p/>'), archive = await readArchive(input, textContext), write = vi.fn();
  const candidate = { ...archive, comment: field === "comment" ? new Uint8Array([1]) : archive.comment, members: field === "order" ? [...archive.members].reverse() : archive.members.map((member, index) => index ? member : { ...member, bytes: field === "bytes" ? new Uint8Array([1]) : member.bytes, directory: field === "directory" ? !member.directory : member.directory, modified: field === "date" ? new Date("2000-01-01T00:00:00Z") : member.modified }) };
  await expect(publishDocumentArchive(candidate, { output: "-" }, { ...textContext, encoding, stdout: { write } }, undefined, input)).rejects.toBeDefined(); expect(write).not.toHaveBeenCalled();
});
it("admits compressed exact output by emitted bytes rather than discarded store size", async () => {
  const { writeArchive } = await import("./archive-write.js"), fs = Volume.fromJSON({ "/compressed": "" }), archive = await readArchive(await textFixture(`<w:p><w:r><w:t>${"Ledger ".repeat(1000)}</w:t></w:r></w:p>`), textContext);
  await writeArchive(archive, { async write(bytes) { fs.appendFileSync("/compressed", bytes); } }, { order: "input", compression: "deflate" }, textContext);
  const input = new Uint8Array(fs.readFileSync("/compressed") as Buffer), admitted = await readArchive(input, textContext), write = vi.fn();
  const budget = new DocumentBudget({ serializedOutput: input.length + 1 });
  await publishDocumentArchive(admitted, { output: "-" }, { ...textContext, budget, encoding, stdout: { write } }, undefined, input);
  expect(write).toHaveBeenCalledWith(expect.any(Uint8Array), expect.any(AbortSignal)); expect(write.mock.calls[0]![0]).toEqual(input);
});
it("owns original bytes and candidate members before asynchronous authentication", async () => {
  const input = await textFixture('<w:p/>'), expected = new Uint8Array(input), archive = await readArchive(input, textContext), write = vi.fn();
  const pending = publishDocumentArchive(archive, { output: "-" }, { ...textContext, encoding, stdout: { write } }, undefined, input);
  input.fill(0); archive.members[0]!.bytes.fill(0); archive.members[0]!.modified.setTime(0);
  await pending; expect(write.mock.calls[0]![0]).toEqual(expected);
});
it("keeps original-byte publication bounded and cancellable before sink writes", async () => {
  const input = await textFixture('<w:p/>'), archive = await readArchive(input, textContext), write = vi.fn();
  await expect(publishDocumentArchive(archive, { output: "-" }, { ...textContext, budget: new DocumentBudget({ serializedOutput: input.length - 1 }), encoding, stdout: { write } }, undefined, input)).rejects.toMatchObject({ code: "limit-exceeded" });
  const controller = new AbortController(); controller.abort();
  await expect(publishDocumentArchive(archive, { output: "-" }, { ...textContext, signal: controller.signal, encoding, stdout: { write } }, undefined, input)).rejects.toMatchObject({ code: "cancelled" }); expect(write).not.toHaveBeenCalled();
});
it("refuses authenticated original-byte packages with enforced protection", async () => {
  const input = await textFixture('<w:p><w:sdt><w:sdtPr><w:lock w:val="contentLocked"/></w:sdtPr><w:sdtContent><w:r><w:t>Keep</w:t></w:r></w:sdtContent></w:sdt></w:p>'), archive = await readArchive(input, textContext), write = vi.fn();
  await expect(publishDocumentArchive(archive, { output: "-" }, { ...textContext, encoding, stdout: { write } }, undefined, input)).rejects.toMatchObject({ code: "unsupported-edit" }); expect(write).not.toHaveBeenCalled();
});
it("admits candidate member counts before allocating an original-byte snapshot", async () => {
  const input = await textFixture('<w:p/>'), source = await readArchive(input, textContext), members = Array.from({ length: 1000 }, (_, index) => ({ ...source.members[0]!, name: `original/${index}.xml`, bytes: new Uint8Array() })), map = vi.spyOn(members, "map"), write = vi.fn();
  await expect(publishDocumentArchive({ ...source, members }, { output: "-" }, { ...textContext, limits: { ...textContext.limits, maxMembers: 32 }, encoding, stdout: { write } }, undefined, input)).rejects.toMatchObject({ code: "limit-exceeded" }); expect(map).not.toHaveBeenCalled(); expect(write).not.toHaveBeenCalled();
});
it.each(["entry", "total"])("admits candidate %s byte bounds before allocating an original-byte snapshot", async field => {
  const input = await textFixture('<w:p/>'), source = await readArchive(input, textContext), members = source.members.map(member => ({ ...member, bytes: new Uint8Array(4096) })), map = vi.spyOn(members, "map"), write = vi.fn();
  await expect(publishDocumentArchive({ ...source, members }, { output: "-" }, { ...textContext, limits: { ...textContext.limits, maxEntryBytes: field === "entry" ? 2048 : 8192, maxTotalBytes: 8192 }, encoding, stdout: { write } }, undefined, input)).rejects.toMatchObject({ code: "limit-exceeded" }); expect(map).not.toHaveBeenCalled(); expect(write).not.toHaveBeenCalled();
});
it("owns modeled member fields without evaluating arbitrary extra properties", async () => {
  const input = await textFixture('<w:p/>'), archive = await readArchive(input, textContext), access = vi.fn(() => { throw new Error("Unmodeled field evaluated"); }), write = vi.fn();
  Object.defineProperty(archive.members[0]!, "extra", { enumerable: true, get: access });
  await publishDocumentArchive(archive, { output: "-" }, { ...textContext, encoding, stdout: { write } }, undefined, input);
  expect(access).not.toHaveBeenCalled(); expect(write.mock.calls[0]![0]).toEqual(input);
});
