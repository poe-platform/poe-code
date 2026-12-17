import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, FsError, mkdirFusePath, statFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource, type FuseFileSystem } from "safe-bash-contracts";
import { createRgCommand } from "./index.js";

async function fixture() {
  const fs = createMemoryFuseFileSystem();
  for (const name of ["src", "src/nested", "src/skip"]) await mkdirFusePath(fs, `/${name}`);
  for (const [name, contents] of [[".ignore", "skip/\n*.log\n!nested/keep.log\n"], ["root.txt", "root"],
    ["nested/a.txt", "a"], ["nested/keep.log", "keep"], ["skip/no.txt", "ignored"], [".hidden", "hidden"]]) {
    await writeFuseFile(fs, `/src/${name}`, new TextEncoder().encode(contents));
  }
  await symlinkFusePath(fs, "/src/nested", "/src/link");
  const paths = [".ignore", ".hidden", "root.txt", "nested", "nested/a.txt", "nested/keep.log", "skip", "skip/no.txt", "link"];
  const rows = await Promise.all(paths.map(async path => ({ path: new TextEncoder().encode(path),
    type: (await statFusePath(fs, `/src/${path}`, { followFinal: false })).type,
    attr: await statFusePath(fs, `/src/${path}`, { followFinal: false }),
  })));
  return { fs, rows };
}

async function run(fs: FuseFileSystem, flags: string[] = [], maxFiles?: number) {
  const values = createCommandArguments(["--files", "--no-ignore-parent", ...flags, "src"]);
  let stdout = "", stderr = "";
  const result = await createRgCommand(maxFiles === undefined ? {} : { maxFiles }).execute({
    command: "rg", args: values.args, argumentValues: values, fs, cwd: "/", env: {},
    signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr };
}

for (const flags of [[], ["--max-depth", "1"], ["--max-filesize", "3"], ["--sort", "modified"], ["-g", "*.txt"]]) {
  test(`rg --files consumes a bounded tree while preserving selection: ${flags.join(" ")}`, async () => {
    const { fs, rows } = await fixture();
    let scans = 0, directories = 0;
    try {
      const expected = await run(fs, flags);
      const view = { ...fs,
        async scanTree(_ino: unknown, _maxEntries: number, maxDepth: number, options?: { stat?: boolean }) {
          scans++;
          assert.equal(maxDepth, flags.includes("--max-depth") ? 1 : Infinity);
          assert.equal(Boolean(options?.stat), flags.includes("--max-filesize") || flags.includes("--sort"));
          return rows.filter(row => new TextDecoder().decode(row.path).split("/").length <= maxDepth);
        },
        async opendir(...args: Parameters<typeof fs.opendir>) { directories++; return fs.opendir(...args); },
      };
      assert.deepEqual(await run(view, flags), expected);
      assert.equal(scans, 1);
      assert.equal(directories, 0);
    } finally { await fs.destroy(); }
  });
}

for (const kind of ["boundary", "unsupported", "malformed", "follow", "limit"] as const) {
  test(`rg --files preserves ordinary traversal for ${kind}`, async () => {
    const { fs, rows } = await fixture();
    let scans = 0, directories = 0;
    const flags = kind === "follow" ? ["-L"] : [];
    const maxFiles = kind === "limit" ? 2 : undefined;
    try {
      const expected = await run(fs, flags, maxFiles);
      const view = { ...fs,
        async scanTree() {
          scans++;
          if (kind === "unsupported") throw new FsError("ENOTSUP");
          if (kind === "malformed") return [rows[0]!, rows[0]!];
          if (kind === "boundary") return rows.filter(row => !new TextDecoder().decode(row.path).startsWith("nested/"))
            .map(row => new TextDecoder().decode(row.path) === "nested" ? { ...row, fallback: true } : row);
          return rows;
        },
        async opendir(...args: Parameters<typeof fs.opendir>) { directories++; return fs.opendir(...args); },
      };
      assert.deepEqual(await run(view, flags, maxFiles), expected);
      assert.ok(directories > 0);
      assert.equal(scans > 0, kind !== "follow");
    } finally { await fs.destroy(); }
  });
}

for (const flags of [["-c", "root"], ["-l", "root"], ["-c", "-q", "root"]]) {
  test(`recursive rg search reuses observed directories: ${flags.join(" ")}`, async () => {
    const { fs, rows } = await fixture();
    let scans = 0, directories = 0;
    try {
      const expected = await run(fs, flags);
      const view = { ...fs,
        async scanTree() { scans++; return rows; },
        async opendir(...args: Parameters<typeof fs.opendir>) { directories++; return fs.opendir(...args); },
      };
      assert.deepEqual(await run(view, flags), expected);
      assert.equal(scans, 1);
      assert.equal(directories, 0);
    } finally { await fs.destroy(); }
  });
}
