import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, dirname, toByteSource } from "safe-bash-contracts";
import { createRgCommand } from "./index.js";

// Documented ripgrep 14.1.1 automatic filtering: repository excludes outrank
// global excludes; .gitignore, .ignore and .rgignore outrank both.
async function run(files: Record<string, string>, args: string[] = [], env: Record<string, string> = {}, options: Parameters<typeof createRgCommand>[0] = {}) {
  const fs = createMemoryFuseFileSystem();
  for (const [path, content] of Object.entries(files)) {
    await mkdirFusePath(fs, dirname(path), { recursive: true });
    await writeFuseFile(fs, path, new TextEncoder().encode(content));
  }
  const values = createCommandArguments(["--files", ...args]);
  let stdout = "", stderr = "";
  const result = await createRgCommand(options).execute({
    command: "rg", args: values.args, argumentValues: values, cwd: "/repo", env, fs,
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { stdout, stderr, exitCode: result.exitCode };
}

const repository = {
  "/repo/.git/info/exclude": "repo.txt\n!keep.txt\n",
  "/repo/.gitignore": "local.txt\n!keep.txt\n",
  "/repo/keep.txt": "needle\n",
  "/repo/local.txt": "needle\n",
  "/repo/repo.txt": "needle\n",
  "/repo/global.txt": "needle\n",
};
const globalFiles = { ...repository, "/home/user/.config/git/ignore": "global.txt\nkeep.txt\n" };
const homeEnv = { HOME: "/home/user" };

for (const [args, stdout] of [
  [[], "keep.txt\n"],
  [["--no-ignore-global"], "global.txt\nkeep.txt\n"],
  [["--no-ignore-vcs"], "global.txt\nkeep.txt\nlocal.txt\nrepo.txt\n"],
  [["--no-ignore-vcs", "--no-require-git"], "local.txt\nrepo.txt\n"],
  [["--no-ignore"], "global.txt\nkeep.txt\nlocal.txt\nrepo.txt\n"],
  [["-u"], "global.txt\nkeep.txt\nlocal.txt\nrepo.txt\n"],
  [["--no-ignore-global", "--ignore-global"], "keep.txt\n"],
] as const) {
  test(`repository and global Git ignores: ${args.join(" ") || "defaults"}`, async () => {
    assert.deepEqual(await run(globalFiles, [...args], homeEnv), { stdout, stderr: "", exitCode: 0 });
  });
}

test("global Git config selects excludesFile before the XDG fallback", async () => {
  assert.deepEqual(await run({
    ...globalFiles,
    "/home/user/.gitconfig": '[core]\n excludesFile = "~/custom-ignore"\n',
    "/home/user/custom-ignore": "global.txt\n",
    "/config/git/config": "[core]\nexcludesFile = /wrong-ignore\n",
    "/wrong-ignore": "keep.txt\n",
  }, [], { ...homeEnv, XDG_CONFIG_HOME: "/config" }), { stdout: "keep.txt\n", stderr: "", exitCode: 0 });
});

for (const config of [true, false]) test(`XDG Git ${config ? "config" : "default ignore"} works without HOME`, async () => {
  assert.deepEqual(await run({
    ...repository,
    ...(config ? { "/config/git/config": "[core]\nexcludesFile = /custom-ignore\n", "/custom-ignore": "global.txt\n" }
      : { "/config/git/ignore": "global.txt\n" }),
  }, [], { XDG_CONFIG_HOME: "/config" }), { stdout: "keep.txt\n", stderr: "", exitCode: 0 });
});

test("global rules require a repository unless --no-require-git is supplied", async () => {
  const files = { "/repo/global.txt": "needle\n", "/home/user/.config/git/ignore": "global.txt\n" };
  assert.deepEqual(await run(files, [], homeEnv), { stdout: "global.txt\n", stderr: "", exitCode: 0 });
  assert.deepEqual(await run(files, ["--no-require-git"], homeEnv), { stdout: "", stderr: "", exitCode: 1 });
});

test("repository excludes apply from a child search and stop at a nested repository", async () => {
  const files = {
    "/repo/.git/info/exclude": "ignored.txt\n",
    "/repo/src/ignored.txt": "needle\n",
    "/repo/src/keep.txt": "needle\n",
    "/repo/src/nested/.git/config": "",
    "/repo/src/nested/ignored.txt": "needle\n",
  };
  assert.deepEqual(await run(files, ["src"]), { stdout: "src/keep.txt\nsrc/nested/ignored.txt\n", stderr: "", exitCode: 0 });
  assert.deepEqual(await run(files, ["--no-ignore-parent", "src"]), {
    stdout: "src/ignored.txt\nsrc/keep.txt\nsrc/nested/ignored.txt\n", stderr: "", exitCode: 0,
  });
});

// Recorded ripgrep 15.1.0 behavior: --no-require-git also disables nested
// repository boundaries. Repeated operands exercise cached ignore loading.
for (const ignoreFile of [".gitignore", ".git/info/exclude"]) {
  for (const marker of ["directory", "file"]) {
    test(`nested Git ${marker} preserves inherited ${ignoreFile} with --no-require-git`, async () => {
      const files = {
        "/repo/.git/config": "",
        [`/repo/${ignoreFile}`]: "*.rs\n",
        "/repo/main.rs": "needle\n",
        "/repo/keep.txt": "needle\n",
        "/repo/sub/child.rs": "needle\n",
        "/repo/sub/keep.txt": "needle\n",
        ...(marker === "directory" ? { "/repo/sub/.git/config": "" }
          : { "/repo/sub/.git": "gitdir: ../../nested-git\n" }),
      };
      for (const [flags, stdout] of [
        [["--no-require-git"], "./keep.txt\n./sub/keep.txt\n"],
        [[], "./keep.txt\n./sub/child.rs\n./sub/keep.txt\n"],
        [["--no-require-git", "--no-ignore-vcs"], "./keep.txt\n./main.rs\n./sub/child.rs\n./sub/keep.txt\n"],
      ] as const) {
        assert.deepEqual(await run(files, ["--sort", "path", ...flags, ".", "."]), {
          stdout: stdout + stdout, stderr: "", exitCode: 0,
        });
      }
    });
  }
}

test("--no-require-git still discovers nested repository excludes and honors dot-ignore priority", async () => {
  assert.deepEqual(await run({
    "/repo/.git/info/exclude": "*.rs\n",
    "/repo/sub/.git": "gitdir: ../../nested-git\n",
    "/nested-git/info/exclude": "*.txt\n",
    "/repo/.ignore": "!keep.txt\n",
    "/repo/sub/child.rs": "needle\n",
    "/repo/sub/ignored.txt": "needle\n",
    "/repo/sub/keep.txt": "needle\n",
  }, ["--sort", "path", "--no-require-git", ".", "."]), {
    stdout: "./sub/keep.txt\n./sub/keep.txt\n", stderr: "", exitCode: 0,
  });
});

test("dot ignores override repository excludes and explicit operands remain searchable", async () => {
  assert.deepEqual(await run({ ...repository, "/repo/.ignore": "!repo.txt\n" }), {
    stdout: "global.txt\nkeep.txt\nrepo.txt\n", stderr: "", exitCode: 0,
  });
  assert.deepEqual(await run(repository, ["repo.txt"]), { stdout: "repo.txt\n", stderr: "", exitCode: 0 });
});

test("linked worktrees read excludes from their common Git directory", async () => {
  assert.deepEqual(await run({
    "/repo/.git": "gitdir: ../git/worktrees/repo\n",
    "/git/worktrees/repo/commondir": "../..\n",
    "/git/info/exclude": "ignored.txt\n",
    "/repo/ignored.txt": "needle\n",
    "/repo/keep.txt": "needle\n",
  }), { stdout: "keep.txt\n", stderr: "", exitCode: 0 });
});

test("global basename ignores apply to directory operands outside cwd", async () => {
  assert.deepEqual(await run({
    "/repo/unused.txt": "needle\n",
    "/other/.git/config": "",
    "/other/global.txt": "needle\n",
    "/other/keep.txt": "needle\n",
    "/home/user/.config/git/ignore": "global.txt\n",
  }, ["/other"], homeEnv), { stdout: "/other/keep.txt\n", stderr: "", exitCode: 0 });
});

test("global rules outrank explicit ignore files, while repository excludes can whitelist", async () => {
  assert.deepEqual(await run({
    ...globalFiles,
    "/repo/.explicit": "!global.txt\nkeep.txt\n",
  }, ["--ignore-file", ".explicit"], homeEnv), { stdout: "keep.txt\n", stderr: "", exitCode: 0 });
});

for (const path of ["/repo/.git/info/exclude", "/home/user/.gitconfig", "/home/user/.config/git/ignore"]) {
  test(`Git ignore discovery enforces file byte limits: ${path}`, async () => {
    const result = await run({ ...globalFiles, [path]: "x".repeat(128) }, [], homeEnv, { maxFileBytes: 64 });
    assert.equal(result.exitCode, 2);
    assert.notEqual(result.stderr, "");
  });
}

test("disabled global discovery does not read an oversized virtual config", async () => {
  assert.deepEqual(await run({ ...globalFiles, "/home/user/.gitconfig": "x".repeat(128) },
    ["--no-ignore-global"], homeEnv, { maxFileBytes: 64 }), {
    stdout: "global.txt\nkeep.txt\n", stderr: "", exitCode: 0,
  });
});

const bomFiles = {
  "/repo/.git/config": "",
  "/repo/main.rs": "needle\n",
  "/repo/keep.txt": "needle\n",
  "/repo/src/child.rs": "needle\n",
  "/repo/src/keep.txt": "needle\n",
};
const allBomFiles = "./keep.txt\n./main.rs\n./src/child.rs\n./src/keep.txt\n";

// Recorded ripgrep 15.1.0 behavior: only the start of each ignore file
// accepts a BOM run, before interpreting comments and patterns.
for (const path of [
  "/repo/.gitignore", "/repo/.ignore", "/repo/.rgignore", "/repo/.explicit",
  "/repo/.git/info/exclude", "/config/git/ignore", "/repo/src/.gitignore",
]) {
  const args = ["--sort", "path", ...(path.endsWith(".explicit") ? ["--ignore-file", ".explicit"] : []), "."];
  const env = { XDG_CONFIG_HOME: "/config" };
  const stdout = path === "/repo/src/.gitignore"
    ? "./keep.txt\n./main.rs\n./src/keep.txt\n" : "./keep.txt\n./src/keep.txt\n";
  for (const [label, contents] of [
    ["ordinary rule", "*.rs\n"],
    ["one BOM", "\uFEFF*.rs\n"],
    ["two BOMs", "\uFEFF\uFEFF*.rs\n"],
    ["BOM before comment", "\uFEFF# ignored sources\n*.rs\n"],
  ] as const) {
    test(`ignore-file ${label}: ${path}`, async () => {
      assert.deepEqual(await run({ ...bomFiles, [path]: contents }, args, env), { stdout, stderr: "", exitCode: 0 });
    });
  }
  for (const flag of ["--no-ignore", "-u"]) {
    test(`BOM ignore-file ${flag}: ${path}`, async () => {
      assert.deepEqual(await run({ ...bomFiles, [path]: "\uFEFF*.rs\n" }, [flag, ...args], env), {
        stdout: path.endsWith(".explicit") ? stdout : allBomFiles, stderr: "", exitCode: 0,
      });
    });
  }
}

for (const contents of ["# comment\n\uFEFF*.rs\n", "*\uFEFF.rs\n"]) {
  test(`ignore-file preserves non-leading BOM: ${JSON.stringify(contents)}`, async () => {
    const result = await run({ ...bomFiles, "/repo/.explicit": contents }, ["--ignore-file", ".explicit"]);
    assert.equal(result.exitCode, 2);
    assert.match(result.stderr, /only non-NUL ASCII/);
  });
}

test("file discovery preserves a BOM in a pathname", async () => {
  assert.deepEqual(await run({ "/repo/\uFEFFkeep.txt": "needle\n" }, ["."]), {
    stdout: "./\uFEFFkeep.txt\n", stderr: "", exitCode: 0,
  });
});
