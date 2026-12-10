import { linkFusePath, mkdirFusePath, readFuseFile, statFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import test from "node:test";
import { createPptxCommandEngine, createPresentation, mutateSlides, readPresentationText, readSelectionIndex, readShapes } from "safe-bash-pptx-engine";
import { storedArchive } from "../../../../safe-bash-presentation-engine/tests/fixtures/archive.js";
import { FsError, toByteSource, type PluginHost } from "../../../src/contracts/index.js";
import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { createReadOnlyFuseFileSystem } from "../../../src/fs/readonly/index.js";
import { Shell } from "../../../src/shell/index.js";
import { createPptxCommands, pptxCommands } from "../../../src/commands/pptx/index.js";

const context = {
  limits: { maxBytes: 65536, maxReads: 1000, chunkBytes: 512 },
  archiveLimits: { maxArchiveBytes: 65536, maxEntryBytes: 8192, maxTotalBytes: 32768, maxMembers: 32, maxPathBytes: 256, maxDepth: 16, maxPaxBytes: 1024, maxTextBytes: 8192, chunkSize: 512 },
  xmlLimits: { maxBytes: 8192, maxNodes: 1000, maxDepth: 32 },
  relationshipLimits: { maxBytes: 8192, maxParts: 32, maxRelationships: 64 },
  validationLimits: { maxBytes: 8192, maxNodes: 1000, maxDepth: 32, maxParts: 32, maxRelationships: 64, maxEntries: 32 },
};

function deck(reversed = false) {
  const p = "http://schemas.openxmlformats.org/presentationml/2006/main";
  const r = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const relations = (body: string) => `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${body}</Relationships>`;
  const link = (id: string, type: string, target: string) => `<Relationship Id="${id}" Type="${r}/${type}" Target="${target}"/>`;
  const slide = (name: string) => `<p:sld xmlns:p="${p}"><p:cSld name="${name}"><p:spTree><p:sp><p:nvSpPr><p:cNvPr id="7" name="heading"/></p:nvSpPr></p:sp><p:sp><p:nvSpPr><p:cNvPr id="8" name="heading"/></p:nvSpPr></p:sp><p:sp><p:nvSpPr><p:cNvPr id="9" name="7"/></p:nvSpPr></p:sp></p:spTree></p:cSld></p:sld>`;
  const ordered = reversed ? '<p:sldId id="900" r:id="b"/><p:sldId id="400" r:id="a"/>' : '<p:sldId id="400" r:id="a"/><p:sldId id="900" r:id="b"/>';
  return storedArchive(Object.entries({
    "ppt/slides/slide1.xml": slide("Meadow"),
    "ppt/slides/slide99.xml": slide("Meadow"),
    "[Content_Types].xml": '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/><Override PartName="/ppt/slides/slide1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/><Override PartName="/ppt/slides/slide99.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/></Types>',
    "_rels/.rels": relations(link("root", "officeDocument", "ppt/presentation.xml")),
    "ppt/presentation.xml": `<p:presentation xmlns:p="${p}" xmlns:r="${r}"><p:sldIdLst>${ordered}</p:sldIdLst></p:presentation>`,
    "ppt/_rels/presentation.xml.rels": relations(link("a", "slide", "slides/slide99.xml") + link("b", "slide", "slides/slide1.xml")),
  }).map(([name, xml]) => ({ name, bytes: new TextEncoder().encode(xml) })));
}

async function fixture(register = true) {
  const volume = createMemoryFuseFileSystem();
  await mkdirFusePath(volume, "/work");
  await writeFuseFile(volume, "/work/deck.pptx", Buffer.from(deck()));
  await writeFuseFile(volume, "/work/-deck.pptx", Buffer.from(deck()));
  await writeFuseFile(volume, "/work/\uFEFFdeck.pptx", Buffer.from(deck(true)));
  await writeFuseFile(volume, "/work/inspect.sh", Buffer.from("pptx inspect deck.pptx --slide 2 --json\n"));
  const fs = { ...volume };
  const shell = new Shell({ fs, cwd: "/work" });
  if (register) shell.use(pptxCommands({ engine: createPptxCommandEngine({ context, maxOutputBytes: 65536, maxArgumentBytes: 8192 }) }));
  return { shell, volume, fs };
}

for (const link of ["hardlink", "symlink"]) test(`pptx publication protects secondary input ${link} aliases`, async () => {
  const { shell, volume } = await fixture(false);
  const source = new Uint8Array([7, 8, 9]);
  await writeFuseFile(volume, "/work/source.pptx", Buffer.from(source));
  await linkFusePath(volume, "/work/source.pptx", "/work/alias.pptx");
  if (link === "symlink") await symlinkFusePath(volume, "/work/source.pptx", "/work/source-link.pptx");
  let failure: unknown;
  shell.use(pptxCommands({ engine: { async execute(request) {
    const original = await request.readInput("deck.pptx", 65536);
    await request.readInput(link === "symlink" ? "source-link.pptx" : "source.pptx", 65536);
    try {
      await request.publishOutput!({ inputPath: "deck.pptx", outputPath: "alias.pptx",
        originalBytes: original, bytes: new Uint8Array([1]), inPlace: false, force: true, dryRun: false });
    } catch (error) { failure = error; }
    return { exitCode: 0, stdout: new Uint8Array(), stderr: new Uint8Array() };
  } } }));
  const result = await shell.exec("pptx");
  assert.equal(result.exitCode, 0, result.stdout + result.stderr);
  assert.equal((failure as { code?: string } | undefined)?.code, "io-failure");
  assert.deepEqual(await readFuseFile(volume, "/work/source.pptx"), source);
});

test("pptx adapter publishes atomically and refuses alias, stale and unavailable destinations", async () => {
  for (const scenario of ["new", "existing", "force", "alias", "hardlink", "symlink", "unknown", "stale", "unsupported", "dry-run", "dry-alias", "race"]) {
    const { shell, volume, fs } = await fixture(false);
    const original = deck();
    const output = new Uint8Array([21, 34, 55]);
    if (["existing", "force", "unknown"].includes(scenario)) await writeFuseFile(volume, "/work/out.pptx", Buffer.from("old"));
    if (scenario === "hardlink") await linkFusePath(volume, "/work/deck.pptx", "/work/out.pptx");
    if (scenario === "symlink") await symlinkFusePath(volume, "/work/deck.pptx", "/work/out.pptx");
    if (scenario === "unknown") {
      const lookup = fs.lookup;
      fs.lookup = async (...args) => {
        const entry = await lookup(...args);
        if (new TextDecoder().decode(args[1]) !== "out.pptx") return entry;
        const { revision: ignoredRevision, ...attr } = entry.attr;
        return { ...entry, attr };
      };
    }
    if (scenario === "unsupported") delete fs.publish;
    if (scenario === "race") fs.publish = async () => { throw new FsError("EAGAIN"); };
    let failure: unknown;
    shell.use(pptxCommands({ engine: { async execute(request) {
      await request.readInput("deck.pptx", 65536);
      if (scenario === "stale") await writeFuseFile(volume, "/work/deck.pptx", Buffer.from("changed"));
      try {
        assert.equal(typeof request.publishOutput, "function");
        await request.publishOutput!({ inputPath: "deck.pptx", outputPath: ["alias", "stale", "dry-alias"].includes(scenario) ? "deck.pptx" : "out.pptx", originalBytes: original, bytes: output, inPlace: scenario === "stale", force: ["force", "hardlink", "unknown"].includes(scenario), dryRun: ["dry-run", "dry-alias"].includes(scenario) });
      } catch (error) { failure = error; }
      return { exitCode: 0, stdout: new Uint8Array(), stderr: new Uint8Array() };
    } } }));
    await shell.exec("pptx");
    if (["new", "force", "dry-run"].includes(scenario)) assert.equal(failure, undefined, scenario);
    else assert.equal((failure as { code?: string })?.code, ["stale", "race"].includes(scenario) ? "stale-input" : ["unsupported", "unknown"].includes(scenario) ? "publication-unsupported" : "io-failure", scenario);
    assert.deepEqual(await readFuseFile(volume, "/work/deck.pptx"), scenario === "stale" ? new TextEncoder().encode("changed") : original, scenario);
    if (["new", "force"].includes(scenario)) assert.deepEqual(await readFuseFile(volume, "/work/out.pptx"), output);
    else if (["existing", "unknown"].includes(scenario)) assert.equal(Buffer.from(await readFuseFile(volume, "/work/out.pptx")).toString("utf8"), "old");
    else if (!["hardlink", "symlink"].includes(scenario)) assert.equal((await statFusePath(volume, "/work/out.pptx").then(() => true, error => { if (error.code === "ENOENT") return false; throw error; })), false, scenario);
  }
});

test("pptx XML commands read original bytes and validate before virtual file publication", async () => {
  const namespace = "http://schemas.openxmlformats.org/presentationml/2006/main";
  const originalXml = `<?xml version="1.0"?><show:presentation xmlns:show="${namespace}">\n<show:notesSz cx="5000000" cy="9000000"/>\n</show:presentation>`;
  const changedXml = `<show:presentation xmlns:show="${namespace}"><show:notesSz cx="6000000" cy="8000000"/></show:presentation>`;
  const original = storedArchive(Object.entries({
    "[Content_Types].xml": '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/show.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/></Types>',
    "_rels/.rels": '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="entry" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="show.xml"/></Relationships>',
    "show.xml": originalXml
  }).map(([name, xml]) => ({ name, bytes: new TextEncoder().encode(xml) })));
  for (const scenario of ["new", "in-place", "dry-run", "invalid", "unsupported", "alias", "exists", "force", "race", "dry-readonly", "dry-write-disabled", "readonly", "write-disabled"]) {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/work");
    await writeFuseFile(fs, "/work/deck.pptx", original);
    await writeFuseFile(fs, "/work/change.xml", new TextEncoder().encode(scenario === "invalid" ? "<broken>" : changedXml));
    const native = { ...(["dry-readonly", "readonly"].includes(scenario) ? createReadOnlyFuseFileSystem(fs) : fs) };
    const shell = new Shell({ fs: native, cwd: "/work" }).use(pptxCommands({ engine: createPptxCommandEngine({ context, maxOutputBytes: 65536, maxArgumentBytes: 8192 }) }));
    if (["invalid", "unsupported", "exists", "force"].includes(scenario)) await writeFuseFile(fs, "/work/out.pptx", new TextEncoder().encode("keep"));
    if (["unsupported", "dry-write-disabled", "write-disabled"].includes(scenario)) delete native.publish;
    if (scenario === "race") native.publish = async () => { throw new FsError("EAGAIN"); };
    const read = await shell.exec("pptx xml get deck.pptx --part /show.xml --scope presentation");
    assert.equal(read.exitCode, 0, read.stderr);
    assert.equal(read.stdout, originalXml);
    const pretty = await shell.exec("pptx xml get deck.pptx --part /show.xml --scope presentation --pretty");
    assert.equal(pretty.exitCode, 0, pretty.stderr);
    assert.ok(pretty.stdout.startsWith("Pretty XML (not original bytes)"));
    const flags = scenario === "in-place" ? "--in-place" : `--output ${scenario === "alias" ? "./deck.pptx" : "out.pptx"}${["force", "invalid", "unsupported", "alias"].includes(scenario) ? " --force" : ""}${["dry-run", "dry-readonly", "dry-write-disabled"].includes(scenario) ? " --dry-run" : ""}`;
    const result = await shell.exec(`pptx xml set deck.pptx --part /show.xml --scope presentation --file change.xml ${flags} --json`);
    const envelope = JSON.parse(result.stdout);
    const success = ["new", "in-place", "dry-run", "force"].includes(scenario);
    assert.equal(result.exitCode, success ? 0 : ["invalid", "race", "unsupported", "dry-readonly", "dry-write-disabled", "readonly", "write-disabled"].includes(scenario) ? 1 : 3, `${scenario}: ${result.stdout}`);
    assert.equal(envelope.ok, success, scenario);
    assert.equal(envelope.affected, success ? 1 : 0, scenario);
    assert.equal(result.stderr, "");
    if (scenario !== "in-place") assert.deepEqual(await readFuseFile(fs, "/work/deck.pptx"), original);
    if (["new", "in-place", "force"].includes(scenario)) {
      const output = scenario === "in-place" ? "deck.pptx" : "out.pptx";
      const verified = await shell.exec(`pptx xml get ${output} --part /show.xml --scope presentation`);
      assert.equal(verified.exitCode, 0, verified.stderr);
      assert.equal(verified.stdout, changedXml);
    } else if (["invalid", "unsupported", "exists"].includes(scenario)) assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/out.pptx")), "keep");
    else await assert.rejects(statFusePath(fs, "/work/out.pptx"), { code: "ENOENT" });
  }
});

test("pptx validates empty input and preserves output mode and operation on grammar failures", async () => {
  const { shell, fs } = await fixture();
  fs.open = async () => { assert.fail("invalid grammar must not open input"); };
  fs.read = async () => { assert.fail("invalid grammar must not read input"); };
  for (const [command, operation] of [["schema", "schema"], ["capabilities", "capabilities"], ["help", "help"], ["version", "version"], ["-h", "help"], ["--help", "help"], ["--version", "version"]]) {
    const result = await shell.exec(`pptx ${command} --unknown --json`);
    assert.equal(result.exitCode, 2);
    assert.equal(result.stderr, "");
    assert.deepEqual(JSON.parse(result.stdout), {
      version: 1, operation, ok: false, data: null, warnings: [],
      errors: [{ code: "invalid-value", message: "Unsupported option.", context: { phase: "usage" } }],
      affected: 0, locations: []
    });
  }
  const empty = await shell.exec("pptx inspect '' --json");
  assert.equal(empty.exitCode, 2);
  assert.equal(empty.stderr, "");
  assert.equal(JSON.parse(empty.stdout).errors[0].code, "invalid-value");
  const literal = await shell.exec("pptx inspect --unknown -- --json");
  assert.equal(literal.exitCode, 2);
  assert.equal(literal.stdout, "");
  assert.equal(literal.stderr, "pptx: invalid-value: Unsupported option.\n");
  for (const json of [false, true]) {
    const value = await shell.exec(`pptx inspect deck.pptx --slide 1 --shape --json --unknown${json ? " --json" : ""}`);
    assert.equal(value.exitCode, 2);
    if (json) {
      assert.equal(value.stderr, "");
      assert.equal(JSON.parse(value.stdout).ok, false);
    } else {
      assert.equal(value.stdout, "");
      assert.equal(value.stderr, "pptx: invalid-value: Unsupported option.\n");
    }
  }
});

test("pptx preserves explicit output mode when shell arguments contain invalid UTF-8", async () => {
  const { shell } = await fixture();
  for (const terminated of [false, true]) {
    const result = await shell.exec(`pptx schema $'\\xff' ${terminated ? "-- " : ""}--json`);
    assert.equal(result.exitCode, 2);
    if (terminated) {
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, "pptx: invalid-value: Arguments must be UTF-8.\n");
    } else {
      assert.equal(result.stderr, "");
      const envelope = JSON.parse(result.stdout);
      assert.equal(envelope.operation, "schema");
      assert.equal(envelope.errors[0].message, "Arguments must be UTF-8.");
    }
  }
});

test("pptx reads a nonseekable retained file", async () => {
  const { shell, fs } = await fixture();
  let reads = 0;
  const read = fs.read;
  fs.fileInfo = async () => ({ seekable: false });
  fs.read = async (...args) => {
    assert.equal(args[4]?.signal?.aborted, false);
    reads++;
    return read(...args);
  };
  const result = await shell.exec("pptx inspect deck.pptx --slide 1 --json");
  assert.equal(result.exitCode, 0, result.stdout + result.stderr);
  assert.equal(JSON.parse(result.stdout).data.records[0].id, "400");
  assert.ok(reads > 0);
});

test("pptx refuses unavailable file reads before accessing content", async () => {
  const { shell, fs } = await fixture();
  let reads = 0;
  fs.open = async () => { throw new FsError("ENOTSUP"); };
  fs.read = async () => { reads++; return deck(); };
  const result = await shell.exec("pptx inspect deck.pptx --json");
  assert.equal(result.exitCode, 3);
  assert.equal(JSON.parse(result.stdout).errors[0].code, "io-failure");
  assert.equal(reads, 0);
  assert.equal((await shell.exec("pptx inspect - --slide 1 --json", { stdin: toByteSource(deck()) })).exitCode, 0);
});

test("pptx reads seekable files through a retained handle", async () => {
  const { shell, fs } = await fixture();
  let opens = 0;
  const open = fs.open;
  fs.open = async (...args) => { opens++; return open(...args); };
  fs.fileInfo = async () => ({ seekable: true });
  const result = await shell.exec("pptx inspect deck.pptx --slide 2 --json");
  assert.equal(result.exitCode, 0, result.stdout + result.stderr);
  assert.equal(JSON.parse(result.stdout).data.records[0].id, "900");
  assert.equal(opens, 1);
});

test("pptx collision preflight does not call registration", () => {
  const plugin = pptxCommands({ engine: createPptxCommandEngine({ context, maxOutputBytes: 65536, maxArgumentBytes: 8192 }) });
  let registrations = 0;
  const host = { commands: { has: (name: string) => name === "pptx", register: () => { registrations++; } } } as unknown as PluginHost;
  assert.throws(() => plugin.setup(host), { message: "Command already registered: pptx" });
  assert.equal(registrations, 0);
});

for (const replace of ["false", 1, null]) {
  test(`pptx rejects invalid replacement configuration ${JSON.stringify(replace)}`, () => {
    const engine = createPptxCommandEngine({ context, maxOutputBytes: 65536, maxArgumentBytes: 8192 });
    const options = { engine, replace: replace as unknown as boolean };
    for (const factory of [createPptxCommands, pptxCommands]) {
      assert.throws(() => factory(options), { name: "TypeError", message: "pptx replace must be boolean" });
    }
  });
}

test("pptx registration is opt-in, reusable across shells and replaceable only explicitly", async () => {
  const { shell } = await fixture(false);
  assert.equal(shell.commands.has("pptx"), false);
  assert.equal((await shell.exec("pptx --help")).exitCode, 127);
  const engine = createPptxCommandEngine({ context, maxOutputBytes: 65536, maxArgumentBytes: 8192 });
  const plugin = pptxCommands({ engine });
  shell.use(plugin);
  const other = (await fixture(false)).shell.use(plugin);
  assert.equal((await other.exec("pptx schema inspect --json")).exitCode, 0);
  other.use(pptxCommands({ engine }));
  await assert.rejects(other.exec("pptx --help"), { message: "Command already registered: pptx" });
  assert.equal((await shell.exec("pptx --help")).exitCode, 0);
  shell.use(pptxCommands({ engine, replace: true }));
  assert.equal((await shell.exec("pptx inspect deck.pptx --slide 1 --json")).exitCode, 0);
});

test("pptx accepts quoted Unicode paths and byte pipelines in a virtual script", async () => {
  const { shell, volume } = await fixture();
  await writeFuseFile(volume, "/work/coast '$ τ.pptx", Buffer.from(deck()));
  await writeFuseFile(volume, "/work/quoted script.sh", Buffer.from(`pptx inspect --slide 1 --json -- "coast '\\$ τ.pptx"\npptx inspect - --slide 2 --json | pptx schema inspect --json\n`));
  const script = await shell.exec("sh 'quoted script.sh'", { stdin: toByteSource(deck()) });
  assert.equal(script.exitCode, 0, script.stderr);
  const [inspection, schema] = script.stdout.trim().split("\n").map(line => JSON.parse(line));
  assert.equal(inspection.data.records[0].id, "400");
  assert.equal(schema.operation, "schema");
  shell.commands.register({ name: "deck_bytes", async execute(command) {
    const bytes = deck();
    await command.stdout.write(bytes.subarray(0, 79));
    await command.stdout.write(bytes.subarray(79));
    return { exitCode: 0 };
  } });
  const piped = await shell.exec("deck_bytes | pptx inspect - --slide 2 --json");
  assert.equal(piped.exitCode, 0, piped.stderr);
  assert.equal(JSON.parse(piped.stdout).data.records[0].id, "900");
});

test("pptx bounds seekable and nonseekable file inputs", async () => {
  for (const seekable of [false, true]) {
    const { shell, fs, volume } = await fixture();
    fs.fileInfo = async () => ({ seekable });
    await writeFuseFile(volume, "/work/deck.pptx", new Uint8Array(65537));
    const result = await shell.exec("pptx inspect deck.pptx --json");
    assert.equal(result.exitCode, 4);
    assert.equal(JSON.parse(result.stdout).errors[0].code, "resource-limit");
  }
});

test("pptx does not reopen unavailable input and releases acquired handles", async () => {
  for (const phase of ["acquisition", "empty", "partial"]) {
    const { shell, fs, volume } = await fixture();
    const open = fs.open, release = fs.release;
    let opens = 0, releases = 0;
    fs.fileInfo = async () => ({ seekable: false });
    fs.open = async (...args) => {
      opens++;
      if (phase === "acquisition") throw new FsError("ENOTSUP");
      return open(...args);
    };
    fs.read = async (_inode, _handle, offset) => {
      if (phase === "partial" && offset === 0n) return deck().subarray(0, 10);
      throw new FsError("ENOTSUP");
    };
    fs.release = async (...args) => { releases++; return release(...args); };
    const result = await shell.exec("pptx inspect deck.pptx --slide 1 --json");
    assert.equal(result.exitCode, 3, result.stdout + result.stderr);
    assert.equal(JSON.parse(result.stdout).errors[0].code, "io-failure");
    assert.equal(opens, 1);
    assert.equal(releases, phase === "acquisition" ? 0 : 1);
    assert.deepEqual(await readFuseFile(volume, "/work/deck.pptx"), deck());
  }
});

test("pptx direct command contexts classify synchronous unavailable acquisition", async () => {
  const { shell, fs } = await fixture();
  fs.open = () => { throw new FsError("ENOTSUP"); };
  const command = createPptxCommands({ engine: createPptxCommandEngine({ context, maxOutputBytes: 65536, maxArgumentBytes: 8192 }) })[0]!;
  shell.use((invocation) => command.execute({ ...invocation, fs }));
  const result = await shell.exec("pptx inspect deck.pptx --slide 1 --json");
  assert.equal(result.exitCode, 3, result.stdout + result.stderr);
  assert.equal(JSON.parse(result.stdout).errors[0].code, "io-failure");
});

test("pptx preserves producer-reused native read buffers", async () => {
  const { shell, fs } = await fixture();
  const bytes = deck(), chunk = new Uint8Array(31), release = fs.release;
  fs.fileInfo = async () => ({ seekable: false });
  fs.read = async (_inode, _handle, offset, size) => {
    const start = Number(offset), length = Math.min(chunk.length, size, bytes.length - start);
    chunk.set(bytes.subarray(start, start + length));
    return chunk.subarray(0, length);
  };
  fs.release = async (...args) => { chunk.fill(0); return release(...args); };
  const result = await shell.exec("pptx inspect deck.pptx --slide 1 --json");
  assert.equal(result.exitCode, 0, result.stdout + result.stderr);
  assert.equal(JSON.parse(result.stdout).data.records[0].id, "400");
});

test("pptx forwards cancellation to file reads and releases its handle", async () => {
  const { shell, fs } = await fixture();
  const controller = new AbortController();
  const reason = new Error("stop reading");
  let observed: AbortSignal | undefined;
  let closed = false;
  const release = fs.release;
  fs.fileInfo = async () => ({ seekable: false });
  fs.read = async (_inode, _handle, offset, _size, options) => {
    observed = options?.signal;
    if (offset === 0n) return deck().subarray(0, 20);
    controller.abort(reason);
    options?.signal?.throwIfAborted();
    return new Uint8Array();
  };
  fs.release = async (...args) => { closed = true; return release(...args); };
  await assert.rejects(shell.exec("pptx inspect deck.pptx --json", { signal: controller.signal }), error => error === reason);
  assert.equal(observed?.aborted, true);
  assert.equal(closed, true);
});

test("pptx observes cancellation after file acquisition before reading content", async () => {
  const { shell, fs } = await fixture();
  const controller = new AbortController();
  const reason = new Error("stop admission");
  let reads = 0;
  const open = fs.open;
  fs.open = async (...args) => {
    const handle = await open(...args);
    controller.abort(reason);
    return handle;
  };
  fs.read = async () => { reads++; return deck(); };
  await assert.rejects(shell.exec("pptx inspect deck.pptx --json", { signal: controller.signal }), error => error === reason);
  assert.equal(reads, 0);
});

test("pptx inspection follows slide order with the same identity through SDK and CLI", async () => {
  const { shell } = await fixture();
  const output = await shell.exec("pptx inspect deck.pptx --slide 1 --json");
  assert.equal(output.exitCode, 0, output.stderr);
  const result = JSON.parse(output.stdout);
  assert.equal(result.version, 1);
  assert.equal(result.operation, "inspect");
  assert.equal(result.affected, 0);
  assert.equal(result.data.records[0].id, "400");
  assert.equal(result.data.records[0].part, "/ppt/slides/slide99.xml");
  const index = await readSelectionIndex(deck(), context);
  assert.deepEqual(result.locations, index.select({ kind: "slide", position: { coordinateSystem: "one-based", value: 1 } }).map(record => record.location));
});

test("pptx human inspection shows ordered names and owning identities", async () => {
  const result = await (await fixture()).shell.exec("pptx inspect deck.pptx --slide 1");
  assert.equal(result.stdout, 'slide 1 "Meadow" id="400" owner="/ppt/slides/slide99.xml"\n');
  assert.equal(result.stderr, "");
});

test("pptx scopes duplicate object names to a slide and requires explicit all", async () => {
  const { shell } = await fixture();
  const ambiguous = await shell.exec("pptx inspect deck.pptx --slide 1 --shape heading --json");
  assert.equal(ambiguous.exitCode, 1);
  assert.equal(JSON.parse(ambiguous.stdout).errors[0].code, "ambiguous-selection");
  const selected = await shell.exec("pptx inspect deck.pptx --slide 1 --shape heading --all --json");
  assert.equal(selected.exitCode, 0, selected.stderr);
  assert.deepEqual(JSON.parse(selected.stdout).data.records.map((record: { id: string }) => record.id), ["7", "8"]);
});

test("pptx rejects stale tokens and preserves IDs after reorder", async () => {
  const { shell, volume } = await fixture();
  const initial = JSON.parse((await shell.exec("pptx inspect deck.pptx --slide 1 --json")).stdout);
  const token = initial.data.records[0].token;
  assert.equal((await shell.exec(`pptx inspect deck.pptx --select '${token}' --json`)).exitCode, 0);
  await writeFuseFile(volume, "/work/deck.pptx", Buffer.from(deck(true)));
  const stale = await shell.exec(`pptx inspect deck.pptx --select '${token}' --json`);
  assert.equal(stale.exitCode, 1);
  assert.equal(JSON.parse(stale.stdout).errors[0].code, "stale-selection");
  const moved = JSON.parse((await shell.exec("pptx inspect deck.pptx --slide 2 --json")).stdout);
  assert.equal(moved.data.records[0].id, "400");
});

test("pptx discovery is explicit and reports the narrow read profile", async () => {
  const { shell } = await fixture();
  const schema = await shell.exec("pptx schema inspect --json");
  assert.equal(schema.exitCode, 0, schema.stderr);
  assert.equal(JSON.parse(schema.stdout).data.operations.inspect.options.properties.slide.minimum, 1);
  assert.equal(JSON.parse(schema.stdout).data.operations.inspect.options.additionalProperties, false);
  assert.equal(JSON.parse(schema.stdout).data.operations.inspect.result.properties.version.const, 1);
  assert.equal(JSON.parse(schema.stdout).data.operations.inspect.selectionQuery.additionalProperties, false);
  const capabilities = JSON.parse((await shell.exec("pptx capabilities --json")).stdout);
  assert.equal(capabilities.data.features.selectors.level, "read");
  assert.equal(capabilities.data.features.editing.level, "reject");
  assert.ok((await shell.exec("pptx --help")).stdout.includes("--slide N"));
});

test("pptx reports output admission failure as a bounded JSON result", async () => {
  const { shell } = await fixture();
  shell.use(pptxCommands({ engine: createPptxCommandEngine({ context, maxOutputBytes: 512, maxArgumentBytes: 8192 }), replace: true }));
  const result = await shell.exec("pptx inspect deck.pptx --json");
  assert.equal(result.exitCode, 4);
  const body = JSON.parse(result.stdout);
  assert.equal(body.ok, false);
  assert.equal(body.data, null);
  assert.equal(body.errors[0].code, "resource-limit");
  assert.ok(new TextEncoder().encode(result.stdout).length <= 512);
});

for (const args of ["--slide 0", "--slide -1", "--slide 1.5", "--slide 1 --slide 2", "--shape heading", "--scope nowhere", "--output out.pptx", "--select x --slide 1", "--all --all"]) {
  test(`pptx rejects invalid inspection arguments ${args}`, async () => {
    const result = await (await fixture()).shell.exec(`pptx inspect deck.pptx ${args} --json`);
    assert.equal(result.exitCode, 2, result.stderr);
    assert.equal(JSON.parse(result.stdout).ok, false);
  });
}

test("pptx separates missing selections, missing files and option-terminated paths", async () => {
  const { shell } = await fixture();
  assert.equal((await shell.exec("pptx inspect deck.pptx --slide 3 --json")).exitCode, 1);
  assert.equal((await shell.exec("pptx inspect absent.pptx --json")).exitCode, 3);
  assert.equal((await shell.exec("pptx inspect --json -- -deck.pptx")).exitCode, 0);
});

test("pptx treats numeric shape strings as names within the owning slide", async () => {
  const result = await (await fixture()).shell.exec("pptx inspect deck.pptx --slide 2 --shape 7 --json");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).data.records[0].id, "9");
  assert.equal(JSON.parse(result.stdout).data.records[0].part, "/ppt/slides/slide1.xml");
});

test("pptx classifies malformed location tokens as usage failures", async () => {
  const result = await (await fixture()).shell.exec("pptx inspect deck.pptx --select malformed --json");
  assert.equal(result.exitCode, 2);
  assert.equal(JSON.parse(result.stdout).errors[0].code, "invalid-selection");
  const absent = await (await fixture()).shell.exec("pptx inspect absent.pptx --select malformed --json");
  assert.equal(absent.exitCode, 2);
  assert.equal(JSON.parse(absent.stdout).errors[0].code, "invalid-selection");
});

test("pptx rejects malformed part selectors before attempting file reads", async () => {
  const result = await (await fixture()).shell.exec("pptx inspect absent.pptx --part ../outside.xml --json");
  assert.equal(result.exitCode, 2);
  assert.equal(JSON.parse(result.stdout).errors[0].code, "invalid-selection");
});

test("pptx preserves an initial byte-order character in a literal filename", async () => {
  const result = await (await fixture()).shell.exec("pptx inspect '\uFEFFdeck.pptx' --slide 1 --json");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).data.records[0].id, "900");
});

test("pptx accepts bounded stdin and virtual script workflows", async () => {
  const { shell } = await fixture();
  const input = await shell.exec("pptx inspect - --slide 1 --json", { stdin: toByteSource(deck()) });
  assert.equal(input.exitCode, 0, input.stderr);
  assert.equal(JSON.parse(input.stdout).data.records[0].id, "400");
  const script = await shell.exec("sh inspect.sh");
  assert.equal(script.exitCode, 0, script.stderr);
  assert.equal(JSON.parse(script.stdout).data.records[0].id, "900");
  const over = await shell.exec("pptx inspect - --json", { stdin: toByteSource(new Uint8Array(65537)) });
  assert.equal(over.exitCode, 4);
  assert.equal(JSON.parse(over.stdout).errors[0].code, "resource-limit");
});


test("pptx text reads Unicode, empty bodies and hidden slides through the registered command", async () => {
  const { shell, volume } = await fixture();
  const created = await createPresentation({ slides: [
    { shapes: [{ name: "Caption", x: 0, y: 0, width: 100, height: 100, text: "雪 café\nNext paragraph" }, { name: "Empty", x: 0, y: 0, width: 100, height: 100, text: "" }] },
    { shapes: [{ name: "Hidden caption", x: 0, y: 0, width: 100, height: 100, text: "Hidden content" }] }
  ] }, context);
  const source = await mutateSlides(created, { selection: {kind: "slide", position: {coordinateSystem: "one-based", value: 2}}, hidden: true }, context);
  await writeFuseFile(volume, "/work/text.pptx", Buffer.from(source));
  const result = await shell.exec("pptx text get text.pptx --json");
  assert.equal(result.exitCode, 0, result.stdout);
  assert.equal(result.stderr, "");
  const data = JSON.parse(result.stdout).data;
  assert.equal(data.text, "雪 café\nNext paragraph\n\nHidden content");
  assert.equal(data.order, "structural");
  assert.deepEqual(data.segments.map((segment: {text: string}) => segment.text), ["雪 café\nNext paragraph", "", "Hidden content"]);
  assert.deepEqual(data, await readPresentationText(source, {}, context));
  const stdin = await shell.exec("pptx text get - --json", {stdin: toByteSource(source)});
  assert.equal(stdin.exitCode, 0, stdin.stdout);
  assert.deepEqual(JSON.parse(stdin.stdout).data, data);
  const selected = await shell.exec("pptx text text.pptx --slide 1 --shape Caption");
  assert.equal(selected.exitCode, 0, selected.stderr);
  assert.equal(selected.stdout, "雪 café\nNext paragraph");
  assert.deepEqual(await readFuseFile(volume, "/work/text.pptx"), source);
});

test("pptx selection editing preserves exact drawing order and arithmetic through the shell", async t => {
  const timer = globalThis.setTimeout;
  t.mock.method(globalThis, "setTimeout", ((callback: () => void, delay?: number) =>
    delay === 0 ? setImmediate(callback) : timer(callback, delay)) as typeof setTimeout);
  const { shell, volume } = await fixture();
  const original = await createPresentation({ slides: [{ shapes: [
    { name: "First", x: 10, y: 20, width: 10, height: 20, text: "one" },
    { name: "Second", x: 40, y: 50, width: 20, height: 20, text: "two" },
    { name: "Third", x: 100, y: 80, width: 30, height: 20, text: "three" }
  ] }] }, context);
  await writeFuseFile(volume, "/work/selection.pptx", Buffer.from(original));
  const bytes = () => readFuseFile(volume, "/work/selection.pptx");
  for (const args of ["align --alignment top", "distribute --axis horizontal"]) {
    const result = await shell.exec(`pptx shapes ${args} selection.pptx --slide 1 --all --coordinate-system slide --in-place --json`);
    assert.equal(result.exitCode, 0, result.stdout + result.stderr);
  }
  let records = await readShapes(await bytes(), {}, context);
  assert.deepEqual(records.map(record => [record.left, record.top]), [[10, 20], [50, 20], [100, 20]]);
  const locationJson = JSON.stringify([records[0]!.location]);
  const moved = await shell.exec(`pptx shapes move selection.pptx --shapes '${locationJson}' --coordinate-system slide --order front --in-place --json`);
  assert.equal(moved.exitCode, 0, moved.stdout + moved.stderr);
  records = await readShapes(await bytes(), {}, context);
  assert.deepEqual(records.map(record => record.shapeId), [3, 4, 2]);
  const duplicate = await shell.exec("pptx shapes duplicate selection.pptx --slide 1 --shape First --coordinate-system slide --offset-x 5emu --offset-y -2emu --in-place --json");
  assert.equal(duplicate.exitCode, 0, duplicate.stdout + duplicate.stderr);
  records = await readShapes(await bytes(), {}, context);
  assert.deepEqual(records.map(record => record.shapeId), [3, 4, 2, 5]);
  assert.deepEqual([records[3]!.left, records[3]!.top], [15, 18]);
  const before = await bytes();
  const invalid = await shell.exec("pptx shapes move selection.pptx --slide 1 --shape First --order back --in-place --json");
  assert.equal(invalid.exitCode, 2, invalid.stdout + invalid.stderr);
  assert.deepEqual(await bytes(), before);
});

test("pptx text replacement runs in a VFS script with explicit match and publication controls", async () => {
  const { shell, volume } = await fixture();
  const input = await createPresentation({ slides: [{ shapes: [{ name: "Caption", x: 0, y: 0, width: 100, height: 100, text: "雪 café 雪" }] }] }, context);
  await writeFuseFile(volume, "/work/input.pptx", Buffer.from(input));
  await writeFuseFile(volume, "/work/replace.sh", Buffer.from("pptx text replace input.pptx --find '雪' --with '海 breeze' --first --output edited.pptx --json\npptx text edited.pptx\n"));
  const edited = await shell.exec("sh replace.sh");
  assert.equal(edited.exitCode, 0, edited.stdout + edited.stderr);
  assert.equal(edited.stdout.split("\n")[1], "海 breeze café 雪");
  assert.deepEqual(await readFuseFile(volume, "/work/input.pptx"), input);
  const conflict = await shell.exec("pptx text replace input.pptx --find '雪' --with '' --all --output edited.pptx --json");
  assert.equal(conflict.exitCode, 3, conflict.stdout + conflict.stderr);
  const outputBefore = await readFuseFile(volume, "/work/edited.pptx");
  const dry = await shell.exec("pptx text replace edited.pptx --find '雪' --with '' --all --in-place --dry-run --json");
  assert.equal(dry.exitCode, 0, dry.stdout + dry.stderr);
  assert.deepEqual(await readFuseFile(volume, "/work/edited.pptx"), outputBefore);
  const missing = await shell.exec("pptx text replace edited.pptx --find absent --with '' --all --in-place --json");
  assert.equal(missing.exitCode, 1, missing.stdout + missing.stderr);
  assert.deepEqual(await readFuseFile(volume, "/work/edited.pptx"), outputBefore);
  const inplace = await shell.exec("pptx text replace edited.pptx --find '雪' --with '' --all --in-place --json");
  assert.equal(inplace.exitCode, 0, inplace.stdout + inplace.stderr);
  assert.equal((await readPresentationText(await readFuseFile(volume, "/work/edited.pptx"), {}, context)).text, "海 breeze café ");
});
