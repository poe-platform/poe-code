import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, FsError, mkdirFusePath, writeFuseFile, symlinkFusePath, removeFusePath } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource, type FuseFileSystem } from "safe-bash-contracts";
import { createRgCommand } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
async function fixture() {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/tree");
  await mkdirFusePath(fs, "/outside");
  await writeFuseFile(fs, "/tree/a", encode("before\nneedle\nafter\n"));
  await writeFuseFile(fs, "/tree/b", encode("other\n"));
  await writeFuseFile(fs, "/tree/.hidden", encode("needle\n"));
  await writeFuseFile(fs, "/outside/secret", encode("needle\n"));
  return fs;
}
async function run(fs: FuseFileSystem, args: string[] = ["--indexed", "--no-ignore", "-F", "needle", "/tree"]) {
  const values = createCommandArguments(args);
  let stdout = "", stderr = "";
  const result = await createRgCommand().execute({
    command: "rg", args: values.args, argumentValues: values, fs, cwd: "/", env: {},
    signal: new AbortController().signal, stdin: toByteSource(""), stdinIsDefault: true,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr };
}

test("indexed candidates reuse matching and line/context output without directory enumeration", async () => {
  const fs = await fixture();
  let queries = 0;
  const view = { ...fs,
    async searchCandidates(_ino: unknown, query: { text: string; caseSensitive: boolean; limit: number }) {
      queries++;
      assert.deepEqual(query, { text: "needle", caseSensitive: true, limit: 100 });
      return { paths: [encode("a"), encode("b")], complete: true };
    },
    async opendir() { throw new Error("indexed mode must not enumerate directories"); },
  };
  try {
    const result = await run(view, ["--indexed", "--no-ignore", "-F", "-n", "-C", "1", "needle", "/tree"]);
    assert.deepEqual(result, { exitCode: 0, stdout: "/tree/a-1-before\n/tree/a:2:needle\n/tree/a-3-after\n", stderr: "" });
    assert.equal(queries, 1);
  } finally { await fs.destroy(); }
});

for (const quiet of [false, true]) test(`incomplete candidates report uncertainty even when quiet=${quiet}`, async () => {
  const fs = await fixture();
  const view = { ...fs, async searchCandidates() { return { paths: [encode("a")], complete: false }; } };
  try {
    const result = await run(view, ["--indexed", "--no-ignore", "-F", ...(quiet ? ["-q"] : []), "needle", "/tree"]);
    assert.equal(result.exitCode, 2);
    assert.match(result.stderr, /indexed.*incomplete/i);
    assert.equal(result.stdout, quiet ? "" : "/tree/a:needle\n");
  } finally { await fs.destroy(); }
});

for (const complete of [true, false]) test(`empty candidate response complete=${complete} has truthful status`, async () => {
  const fs = await fixture();
  const view = { ...fs, async searchCandidates() { return { paths: [], complete }; } };
  try {
    const result = await run(view);
    assert.equal(result.exitCode, complete ? 1 : 2);
    assert.equal(result.stdout, "");
    if (!complete) assert.match(result.stderr, /incomplete/);
  } finally { await fs.destroy(); }
});

for (const failure of ["missing", "unsupported", "denied"] as const) test(`indexed ${failure} does not fall back`, async () => {
  const fs = await fixture();
  let traversals = 0;
  const view = { ...fs,
    ...(failure === "missing" ? {} : { async searchCandidates() { throw new FsError(failure === "denied" ? "EACCES" : "ENOTSUP"); } }),
    async opendir() { traversals++; throw new Error("unexpected traversal"); },
  };
  try { const result = await run(view); assert.equal(result.exitCode, 2); assert.notEqual(result.stderr, ""); assert.equal(traversals, 0); }
  finally { await fs.destroy(); }
});

for (const path of ["../outside/secret", "/outside/secret", "a/../b", "a//b", "a/./b", "a\0b", ""]) test(`reject unsafe indexed path ${JSON.stringify(path)}`, async () => {
  const fs = await fixture();
  let reads = 0;
  const view = { ...fs, async searchCandidates() { return { paths: [encode("a"), encode(path)], complete: true }; },
    async open(...args: Parameters<typeof fs.open>) { reads++; return fs.open(...args); },
  };
  try { const result = await run(view); assert.equal(result.exitCode, 2); assert.equal(result.stdout, ""); assert.equal(reads, 0); }
  finally { await fs.destroy(); }
});

for (const path of ["link", "link/secret"]) test(`reject candidate symlink at any component: ${path}`, async () => {
  const fs = await fixture();
  await symlinkFusePath(fs, path === "link" ? "/outside/secret" : "/outside", "/tree/link");
  let outsideLookups = 0;
  const view = { ...fs, async searchCandidates() { return { paths: [encode(path)], complete: true }; },
    async lookup(...args: Parameters<typeof fs.lookup>) {
      if (new TextDecoder().decode(args[1]) === "outside") outsideLookups++;
      return fs.lookup(...args);
    },
  };
  try { const result = await run(view); assert.equal(result.exitCode, 2); assert.equal(result.stdout, ""); assert.equal(outsideLookups, 0); }
  finally { await fs.destroy(); }
});

test("oversized indexed responses are rejected before reading files", async () => {
  const fs = await fixture();
  const view = { ...fs, async searchCandidates() { return { paths: Array.from({ length: 101 }, () => encode("a")), complete: true }; } };
  try { const result = await run(view); assert.equal(result.exitCode, 2); assert.equal(result.stdout, ""); }
  finally { await fs.destroy(); }
});

for (const args of [
  ["--indexed", "--no-ignore", "n.*", "/tree"],
  ["--indexed", "--no-ignore", "-F", "", "/tree"],
  ["--indexed", "--no-ignore", "-F", "-v", "needle", "/tree"],
  ["--indexed", "--no-ignore", "-F", "needle", "/tree", "/outside"],
  ["--indexed", "--no-ignore", "-F", "needle", "/tree/a"],
]) test(`reject unsupported indexed input ${args.join(" ")}`, async () => {
  const fs = await fixture();
  let queries = 0;
  const view = { ...fs, async searchCandidates() { queries++; return { paths: [], complete: true }; } };
  try { const result = await run(view, args); assert.equal(result.exitCode, 2); assert.equal(queries, 0); }
  finally { await fs.destroy(); }
});

test("ordinary recursive search remains exact and never calls indexed capability", async () => {
  const fs = await fixture();
  const view = { ...fs, async searchCandidates() { throw new Error("ordinary search must not use index"); } };
  try {
    const result = await run(view, ["--no-ignore", "-F", "needle", "/tree"]);
    assert.equal(result.exitCode, 0); assert.equal(result.stderr, ""); assert.match(result.stdout, /a:needle/);
  } finally { await fs.destroy(); }
});


test("stale candidates preserve other verified matches and report a partial search", async () => {
  const fs = await fixture();
  const view = { ...fs, async searchCandidates() { return { paths: [encode("gone"), encode("a")], complete: true }; } };
  try { const result = await run(view); assert.equal(result.exitCode, 2); assert.equal(result.stdout, "/tree/a:needle\n"); assert.match(result.stderr, /ENOENT/); }
  finally { await fs.destroy(); }
});

test("candidate replaced by symlink after validation is never followed by file reads", async () => {
  const fs = await fixture();
  let lookups = 0, outside = 0;
  const view = { ...fs, async searchCandidates() { return { paths: [encode("a")], complete: true }; },
    async lookup(...args: Parameters<typeof fs.lookup>) {
      const name = new TextDecoder().decode(args[1]);
      if (name === "a" && ++lookups === 2) {
        await removeFusePath(fs, "/tree/a");
        await symlinkFusePath(fs, "/outside/secret", "/tree/a");
      }
      if (name === "outside") outside++;
      return fs.lookup(...args);
    },
  };
  try { const result = await run(view); assert.equal(result.exitCode, 2); assert.equal(result.stdout, ""); assert.equal(outside, 0); }
  finally { await fs.destroy(); }
});

test("case-insensitive indexed query still verifies candidates using the matcher", async () => {
  const fs = await fixture();
  await writeFuseFile(fs, "/tree/a", encode("NEEDLE\n"));
  const view = { ...fs, async searchCandidates(_ino: unknown, query: { text: string; caseSensitive: boolean }) {
    assert.equal(query.text, "needle"); assert.equal(query.caseSensitive, false);
    return { paths: [encode("a"), encode("b")], complete: true };
  } };
  try { const result = await run(view, ["--indexed", "--no-ignore", "-F", "-i", "needle", "/tree"]); assert.equal(result.exitCode, 0); assert.equal(result.stdout, "/tree/a:NEEDLE\n"); }
  finally { await fs.destroy(); }
});

test("help explains indexed scope and incomplete exit status", async () => {
  const fs = await fixture();
  try { const result = await run(fs, ["--help"]); assert.equal(result.exitCode, 0); assert.match(result.stdout, /--indexed/); assert.match(result.stdout, /[Ii]ncomplete.*exit 2/); }
  finally { await fs.destroy(); }
});


test("hidden candidates are skipped without metadata probes", async () => {
  const fs = await fixture();
  const view = { ...fs, async searchCandidates() { return { paths: [encode(".hidden")], complete: true }; },
    async lookup(...args: Parameters<typeof fs.lookup>) {
      assert.notEqual(new TextDecoder().decode(args[1]), ".hidden"); return fs.lookup(...args);
    },
  };
  try { const result = await run(view); assert.deepEqual(result, { exitCode: 1, stdout: "", stderr: "" }); }
  finally { await fs.destroy(); }
});


test("ancestor replaced by symlink after validation is not followed at open", async () => {
  const fs = await fixture();
  await mkdirFusePath(fs, "/tree/nested");
  await writeFuseFile(fs, "/tree/nested/secret", encode("needle\n"));
  let lookups = 0, outside = 0;
  const view = { ...fs, async searchCandidates() { return { paths: [encode("nested/secret")], complete: true }; },
    async lookup(...args: Parameters<typeof fs.lookup>) {
      const name = new TextDecoder().decode(args[1]);
      if (name === "nested" && ++lookups === 2) {
        await removeFusePath(fs, "/tree/nested", { recursive: true });
        await symlinkFusePath(fs, "/outside", "/tree/nested");
      }
      if (name === "outside") outside++;
      return fs.lookup(...args);
    },
  };
  try { const result = await run(view); assert.equal(result.exitCode, 2); assert.equal(result.stdout, ""); assert.equal(outside, 0); }
  finally { await fs.destroy(); }
});

for (const patternArgs of [["needle"], ["-e", "needle"], ["-F", "needle"]]) test(`indexed literal forms: ${patternArgs.join(" ")}`, async () => {
  const fs = await fixture();
  const view = { ...fs, async searchCandidates() { return { paths: [encode("a")], complete: true }; } };
  try { const result = await run(view, ["--indexed", "--no-ignore", ...patternArgs, "/tree"]); assert.equal(result.exitCode, 0); assert.equal(result.stdout, "/tree/a:needle\n"); }
  finally { await fs.destroy(); }
});

test("indexed read failure cannot be hidden by quiet matching or message suppression", async () => {
  const fs = await fixture();
  await writeFuseFile(fs, "/tree/b", encode("needle\n"));
  let reads = 0;
  const view = { ...fs, async searchCandidates() { return { paths: [encode("a"), encode("b")], complete: true }; },
    async read(...args: Parameters<typeof fs.read>) { if (++reads === 1) throw new FsError("EACCES"); return fs.read(...args); },
  };
  try { const result = await run(view, ["--indexed", "--no-ignore", "-F", "-q", "--no-messages", "needle", "/tree"]); assert.equal(result.exitCode, 2); assert.equal(result.stdout, ""); assert.match(result.stderr, /EACCES/); }
  finally { await fs.destroy(); }
});

for (const [pattern, caseSensitive] of [["needle", false], ["Needle", true], ["ǅ", false], ["ℂ", true]] as const) test(`indexed smart case uses matcher Unicode uppercase semantics: ${pattern}`, async () => {
  const fs = await fixture();
  await mkdirFusePath(fs, "/empty");
  let selectedCase: boolean | undefined;
  const view = { ...fs, async searchCandidates(_ino: unknown, query: { caseSensitive: boolean }) {
    selectedCase = query.caseSensitive; return { paths: [], complete: true };
  } };
  try {
    const flags = ["--no-ignore", "-F", "-S", pattern, "/empty"];
    const expected = await run(fs, flags);
    const result = await run(view, ["--indexed", ...flags]);
    assert.equal(selectedCase, caseSensitive);
    // Providers with narrower Unicode support keep their normal diagnostic.
    assert.deepEqual(result, expected);
  }
  finally { await fs.destroy(); }
});
