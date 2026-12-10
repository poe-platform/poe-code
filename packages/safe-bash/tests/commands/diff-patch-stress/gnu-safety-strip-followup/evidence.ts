import { mkdirFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { dirname } from "node:path";
import { createMemoryFuseFileSystem } from "../../../../src/fs/memory/index.js";
import { creation, cwd, instrument, invoke, replacement, snapshot } from "../safety/helpers.js";

export const fixtures = [
  {
    id: "author-ancestor",
    cwd: "/work",
    files: { target: "old\n", "dir/target": "old\n", input: replacement() },
    links: { alias: "target", linkdir: "dir", linkinput: "input" },
    input: replacement("linkdir/target"),
    selected: { target: "new\n" },
    retainedPath: "linkdir/target",
  },
  {
    id: "independent-ancestor",
    cwd,
    files: { first: "old\n", target: "old\n", "dir/target": "old\n", patch: replacement(), blocker: "old\n" },
    links: { alias: "dir" },
    input: replacement("first") + replacement("alias/target"),
    selected: { first: "new\n", target: "new\n" },
    retainedPath: "alias/target",
  },
  {
    id: "independent-file-parent",
    cwd,
    files: { first: "old\n", target: "old\n", "dir/target": "old\n", patch: replacement(), blocker: "old\n" },
    links: {},
    input: replacement("first") + creation("blocker/child"),
    selected: { first: "new\n", child: "created\n" },
    retainedPath: "blocker/child",
  },
] satisfies readonly Fixture[];

export interface Fixture {
  readonly id: string;
  readonly cwd: string;
  readonly files: Readonly<Record<string, string>>;
  readonly links: Readonly<Record<string, string>>;
  readonly input: string;
  readonly selected: Readonly<Record<string, string>>;
  readonly retainedPath: string;
}

export interface Entry {
  readonly path: string;
  readonly type: string;
  readonly mode: number;
  readonly ino: bigint | undefined;
  readonly dev: bigint | undefined;
  readonly nlink: bigint | undefined;
  readonly data?: string;
  readonly link?: string;
}

export async function capture(fixture: Fixture, args: readonly string[]) {
  const backing = createMemoryFuseFileSystem();
  await mkdirFusePath(backing, fixture.cwd, { recursive: true });
  await writeFuseFile(backing, "/sentinel", Buffer.from("boundary unchanged\n"));
  for (const [path, data] of Object.entries(fixture.files)) {
    await mkdirFusePath(backing, dirname(`${fixture.cwd}/${path}`), { recursive: true });
    await writeFuseFile(backing, `${fixture.cwd}/${path}`, Buffer.from(data));
  }
  for (const [path, target] of Object.entries(fixture.links)) {
    await symlinkFusePath(backing, target, `${fixture.cwd}/${path}`);
  }
  const productBefore = await snapshot(backing) as Entry[];
  const observed = instrument(backing);
  const result = await invoke(observed.fs, "patch", { args, input: fixture.input, cwd: fixture.cwd });
  return {
    id: fixture.id, cwd: fixture.cwd, args, input: fixture.input,
    selectedPaths: args.length === 0 ? Object.keys(fixture.selected) : [...("first" in fixture.files ? ["first"] : []), fixture.retainedPath],
    product: { ...result, before: productBefore, after: await snapshot(backing) as Entry[], mutations: observed.mutations().map(({ method, path }) => ({ method, path })) },
  };
}

export function semanticNamespace(entries: readonly Entry[]) {
  return entries.map(({ path, type, data, link }) => ({ path, type, ...(data === undefined ? {} : { data }), ...(link === undefined ? {} : { link }) }))
    .sort((left, right) => left.path.localeCompare(right.path));
}

export function assertDefaultAcceptance(fixture: Fixture, result: Awaited<ReturnType<typeof capture>>) {
  const expected = semanticNamespace(result.product.before);
  for (const [path, data] of Object.entries(fixture.selected)) {
    const absolute = `${fixture.cwd}/${path}`;
    const entry = { path: absolute, type: "file", data: Buffer.from(data).toString("hex") };
    const index = expected.findIndex(candidate => candidate.path === absolute);
    if (index < 0) expected.push(entry);
    else expected[index] = entry;
  }
  expected.sort((left, right) => left.path.localeCompare(right.path));
  for (const execution of [result.product]) {
    assert.equal(execution.exitCode, 0, execution.stderr);
    assert.equal(execution.stdout, Object.keys(fixture.selected).map(path => `patching file ${path}\n`).join(""));
    assert.equal(execution.stderr, "");
    assert.deepEqual(semanticNamespace(execution.after), expected);
    const createdParents = Object.keys(fixture.selected).filter(path => !execution.before.some(entry => entry.path === `${fixture.cwd}/${path}`))
      .map(path => dirname(`${fixture.cwd}/${path}`));
    const ignored = (entries: readonly Entry[]) => entries.filter(entry => !Object.keys(fixture.selected).some(path => entry.path === `${fixture.cwd}/${path}`))
      .map(entry => createdParents.includes(entry.path) ? { ...entry, nlink: undefined } : entry)
      .sort((left, right) => left.path.localeCompare(right.path));
    assert.deepEqual(ignored(execution.after), ignored(execution.before), "All ignored prefixes, referents, aliases, directories and sentinels retain identities and bytes");
  }
  assert.deepEqual(result.product.mutations, Object.keys(fixture.selected).map(path => ({ method: "publish", path: `${fixture.cwd}/${path}` })));
}
