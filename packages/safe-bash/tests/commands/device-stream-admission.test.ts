import { mkdirFusePath, readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  Shell, agentCommands, createMemoryFuseFileSystem, createReadOnlyFuseFileSystem,
  archiveCommands, fileCommands, streamFormatCommands, streamInspectionCommands,
  structuredCommands, textProgramCommands, type FsOptions, type FuseInode,
} from "../../src/index.js";

async function fixture(mode: "disabled" | "absent", readOnly = false, beforeQuery?: (path: string, options?: FsOptions) => Promise<void>) {
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, "/input.txt", new TextEncoder().encode("first\nsecond\n"));
  await writeFuseFile(memory, "/input.json", new TextEncoder().encode('{"name":"ok"}\n'));
  await writeFuseFile(memory, "/input.yaml", new TextEncoder().encode("name: ok\n"));
  await writeFuseFile(memory, "/filter.jq", new TextEncoder().encode(".name"));
  await mkdirFusePath(memory, "/out");
  await mkdirFusePath(memory, "/dev");
  await writeFuseFile(memory, "/dev/null", new TextEncoder().encode("historical backing row"));
  const backing = readOnly ? createReadOnlyFuseFileSystem(memory) : memory;
  const reads: { path: string; maxBytes: number }[] = [];
  const queries: string[] = [];
  const traps: string[] = [];
  const writes: string[] = [];
  const core = backing;
  const lookup = core.lookup.bind(core), getattr = core.getattr.bind(core), read = core.read.bind(core);
  const paths = new Map<FuseInode, string>([[core.root, "/"]]);
  const pathOf = (ino: FuseInode) => paths.get(ino) ?? "<anonymous>";
  const query = async (path: string, options?: FsOptions) => {
    options?.signal?.throwIfAborted();
    queries.push(path);
    await beforeQuery?.(path, options);
    options?.signal?.throwIfAborted();
  };
  core.lookup = async (parent, name, options) => {
    const base = pathOf(parent);
    const path = `${base === "/" ? "" : base}/${new TextDecoder().decode(name)}`;
    await query(path, options);
    const entry = await lookup(parent, name, options);
    paths.set(entry.ino, path);
    return entry;
  };
  core.getattr = async (ino, fh, options) => { await query(pathOf(ino), options); return getattr(ino, fh, options); };
  core.read = async (...args) => { reads.push({ path: pathOf(args[0]), maxBytes: args[3] }); return read(...args); };
  const create = core.create?.bind(core), publish = core.publish?.bind(core);
  if (create) core.create = async (...args) => {
    const base = pathOf(args[0]);
    writes.push(`${base === "/" ? "" : base}/${new TextDecoder().decode(args[1])}`);
    const entry = await create(...args);
    paths.set(entry.ino, writes.at(-1)!);
    return entry;
  };
  if (publish) core.publish = async (...args) => {
    const base = pathOf(args[0]);
    writes.push(`${base === "/" ? "" : base}/${new TextDecoder().decode(args[1])}`);
    const entry = await publish(...args);
    paths.set(entry.ino, writes.at(-1)!);
    return entry;
  };
  for (const name of ["readStream", "writeStream"] as const) Object.defineProperty(backing, name, {
    value: mode === "absent" ? undefined : () => { traps.push(name); throw new Error(`legacy ${name} called`); },
  });
  const shell = new Shell({ fs: core }).use(agentCommands());
  return { shell, memory, reads, queries, traps, writes };
}

const readLimit = 1024 * 1024;
const ordinaryCases = [
  ["jq", "jq -r -f /filter.jq /input.json", "ok\n", structuredCommands({ replace: true, limits: { maxInputBytes: readLimit } })],
  ["yq", "yq -o json -r .name /input.yaml", "ok\n", undefined],
  ["yq expression file", "yq -o json -r --from-file /filter.jq /input.yaml", "ok\n", undefined],
  ["file", "file -b --mime-type /input.txt", "text/plain\n", fileCommands({ replace: true, limits: { maxSniffBytes: readLimit } })],
  ["tac", "tac /input.txt", "second\nfirst\n", streamInspectionCommands({ replace: true, limits: { maxInputBytes: readLimit } })],
  ["nl", "nl -ba /input.txt", "     1\tfirst\n     2\tsecond\n", streamFormatCommands({ replace: true, limits: { maxInputBytes: readLimit } })],
  ["awk", 'awk \'BEGIN { getline line < "/input.txt"; print line }\'', "first\n", textProgramCommands({ replace: true, maxBufferBytes: readLimit })],
] as const;

for (const mode of ["disabled", "absent"] as const) {
  for (const [name, command, stdout, plugin] of ordinaryCases) for (const maxBytes of plugin ? [undefined, readLimit] : [undefined]) {
    test(`${mode}: ${name} uses native retained reads with ${maxBytes === undefined ? "no quota" : "an explicit quota"}`, async () => {
      const state = await fixture(mode);
      try {
        if (maxBytes !== undefined && plugin) state.shell.use(plugin);
        const result = await state.shell.exec(command);
        assert.equal(result.exitCode, 0, `${result.stderr}; traps=${JSON.stringify(state.traps)}`);
        assert.equal(result.stdout, stdout);
        assert.deepEqual(state.traps, []);
        assert.ok(state.reads.length > 0);
        for (const read of state.reads) {
          assert.ok(state.queries.includes(read.path), read.path);
          assert.ok(read.maxBytes <= (name === "file" ? 256 * 1024 : 65536), read.path);
        }
      } finally { await state.shell.dispose(); }
    });
  }

  test(`${mode}: tar creates, lists and extracts archives with native I/O`, async () => {
    for (const maxBufferedFileBytes of [undefined, 1024 * 1024]) {
      const state = await fixture(mode);
      try {
        if (maxBufferedFileBytes !== undefined)
          state.shell.use(archiveCommands({ replace: true, limits: { maxBufferedFileBytes } }));
        const created = await state.shell.exec("tar -cf /bundle.tar /input.txt");
        assert.equal(created.exitCode, 0, created.stderr);
        assert.equal(new TextDecoder().decode(await readFuseFile(state.memory, "/input.txt")), "first\nsecond\n");
        assert.ok(state.reads.some(read => read.path === "/input.txt"));
        for (const command of ["tar -tf /bundle.tar", "tar -xf /bundle.tar -C /out"]) {
          const result = await state.shell.exec(command);
          assert.equal(result.exitCode, 0, `${command}: ${result.stderr}`);
        }
        assert.equal(new TextDecoder().decode(await readFuseFile(state.memory, "/out/input.txt")), "first\nsecond\n");
        assert.deepEqual(state.traps, []);
        assert.ok(state.queries.includes("/out/input.txt"));
        assert.ok(state.writes.includes("/out/input.txt"));
        assert.ok(state.reads.length > 0);
        for (const read of state.reads) {
          assert.ok(read.maxBytes <= 65536, read.path);
        }
      } finally { await state.shell.dispose(); }
    }
  });

  test(`${mode}: null workflows bypass disabled backing streams and retain the masked row`, async () => {
    const state = await fixture(mode);
    try {
      for (const command of ["jq -R . /dev/null", "yq -o json . /dev/null", "tac /dev/null", "nl /dev/null", 'awk \'BEGIN { print (getline line < "/dev/null") }\'', "file -b --mime-type /dev/null", "tar -cf - /out > /dev/null"]) {
        const result = await state.shell.exec(command);
        assert.equal(result.exitCode, 0, `${command}: ${result.stderr}`);
        assert.equal(result.stdout, command.startsWith("awk") ? "0\n" : command.startsWith("file") ? "inode/chardevice\n" : command.startsWith("yq") ? "null\n" : "");
      }
      assert.deepEqual(state.traps, []);
      assert.ok(state.reads.every(read => read.path !== "/dev/null"));
      assert.ok(state.writes.every(path => path !== "/dev/null"));
      assert.equal(new TextDecoder().decode(await readFuseFile(state.memory, "/dev/null")), "historical backing row");
    } finally { await state.shell.dispose(); }
  });

  test(`${mode}: ordinary read-only writes still fail while null output drains`, async () => {
    const state = await fixture(mode, true);
    try {
      const refused = await state.shell.exec("tar -cf /bundle.tar /out");
      assert.notEqual(refused.exitCode, 0);
      await assert.rejects(statFusePath(state.memory, "/bundle.tar"), { code: "ENOENT" });
      const discarded = await state.shell.exec("tar -cf - /out > /dev/null");
      assert.equal(discarded.exitCode, 0, discarded.stderr);
      assert.deepEqual(state.traps, []);
    } finally { await state.shell.dispose(); }
  });
}

test("disabled: native quotas reject oversized inputs and bound file sniffing", async () => {
  const state = await fixture("disabled");
  try {
    state.shell.use(structuredCommands({ replace: true, limits: { maxInputBytes: 2 } }))
      .use(fileCommands({ replace: true, limits: { maxSniffBytes: 2 } }))
      .use(streamInspectionCommands({ replace: true, limits: { maxInputBytes: 2 } }))
      .use(streamFormatCommands({ replace: true, limits: { maxInputBytes: 2 } }))
      .use(textProgramCommands({ replace: true, maxBufferBytes: 2 }))
      .use(archiveCommands({ replace: true, limits: { maxBufferedFileBytes: 2, maxEntryBytes: 2 } }));
    const file = await state.shell.exec("file /input.txt");
    assert.equal(file.exitCode, 0, file.stderr);
    assert.ok(state.reads.length > 0);
    assert.ok(state.reads.every(read => read.maxBytes <= 2));
    for (const command of ["jq -f /filter.jq /input.json", "tac /input.txt", "nl /input.txt", 'awk \'BEGIN { getline line < "/input.txt"; print line }\'', "tar -cf /bundle.tar /input.txt"]) {
      const result = await state.shell.exec(command);
      assert.notEqual(result.exitCode, 0, command);
    }
    assert.deepEqual(state.traps, []);
  } finally { await state.shell.dispose(); }
});

for (const [name, command] of [...ordinaryCases, ["tar", "tar -cf /bundle.tar /input.txt"]] as const) {
  test(`disabled: ${name} cancellation during native metadata admission does not start I/O`, async () => {
    const controller = new AbortController();
    let entered!: () => void;
    let release!: () => void;
    const admitted = new Promise<void>(resolve => { entered = resolve; });
    const pending = new Promise<void>(resolve => { release = resolve; });
    let active = 0;
    const state = await fixture("disabled", false, async (_path, options) => {
      assert.ok(options?.signal);
      active++;
      entered();
      try { await pending; }
      finally { active--; }
    });
    try {
      const running = state.shell.exec(command, { signal: controller.signal });
      const reason = new Error("cancel capability admission");
      const rejected = assert.rejects(running, error => error === reason);
      await admitted;
      controller.abort(reason);
      release();
      await rejected;
      assert.equal(active, 0);
      assert.deepEqual(state.traps, []);
      assert.equal(state.reads.length, 0);
      assert.deepEqual(state.writes, []);
    } finally { release(); await state.shell.dispose(); }
  });
}
