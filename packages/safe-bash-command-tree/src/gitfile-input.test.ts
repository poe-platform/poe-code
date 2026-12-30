import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { createTreeCommand } from "./index.js";

async function run(option: string, source: string, input: string, rules: string, flags: string[]) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/rules.ignore", Buffer.from(rules));
    if (source === "file") await writeFuseFile(fs, "/list.txt", Buffer.from(input));
    const lookup = fs.lookup.bind(fs);
    fs.lookup = async (parent, name, options) => {
      assert.ok(["rules.ignore", ...(source === "file" ? ["list.txt"] : [])].includes(Buffer.from(name).toString()),
        "only supplied metadata and list files may be looked up");
      return lookup(parent, name, options);
    };
    let stdout = "", stderr = "";
    const result = await createTreeCommand().execute({
      command: "tree", args: [option, "--charset=ASCII", "-n", ...flags, ...(source === "file" ? ["list.txt"] : [])],
      cwd: "/", env: { LC_ALL: "C" }, fs, stdin: toByteSource(source === "stdin" ? input : ""),
      signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0);
    assert.equal(stderr, "");
    return stdout;
  } finally { await fs.destroy(); }
}

// Recorded tree 2.2.1 contents and counts, using lists whose paths do not exist.
for (const option of ["--fromfile", "--fromtabfile"]) {
  for (const source of ["stdin", "file"]) {
    for (const format of ["text", "json", "xml"]) {
      for (const filter of ["gitfile", "exclude", "none"]) {
        test(`${option} ${source} ${format} applies ${filter} filtering`, async () => {
          const input = option === "--fromfile" ? "keep.txt\ndrop.tmp\ndir/inside.tmp\ndir/readme.md\n"
            : "keep.txt\ndrop.tmp\ndir\n\tinside.tmp\n\treadme.md\n";
          const flags = filter === "gitfile" ? ["--gitfile", "rules.ignore"] : filter === "exclude" ? ["-I", "*.tmp"] : [];
          if (format !== "text") flags.push(format === "json" ? "-Ji" : "-Xi");
          const stdout = await run(option, source, input, "*.tmp\n", flags);
          const label = source === "file" ? "list.txt" : ".";
          const filtered = filter !== "none";
          if (format === "json") {
            assert.deepEqual(JSON.parse(stdout), [
              { type: source === "file" ? "file" : "directory", name: label, contents: [
                { type: "directory", name: "dir", contents: [
                  ...(!filtered ? [{ type: "file", name: "inside.tmp" }] : []), { type: "file", name: "readme.md" },
                ] },
                ...(!filtered ? [{ type: "file", name: "drop.tmp" }] : []), { type: "file", name: "keep.txt" },
              ] },
              { type: "report", directories: 2, files: filtered ? 2 : 4 },
            ]);
          } else if (format === "text") {
            assert.equal(stdout, filtered ? `${label}\n|-- dir\n|   \`-- readme.md\n\`-- keep.txt\n\n2 directories, 2 files\n`
              : `${label}\n|-- dir\n|   |-- inside.tmp\n|   \`-- readme.md\n|-- drop.tmp\n\`-- keep.txt\n\n2 directories, 4 files\n`);
          } else {
            assert.equal(stdout, `<?xml version="1.0" encoding="ASCII"?><tree><${source === "file" ? "file" : "directory"} name="${label}">\n<directory name="dir">\n${filtered ? "" : '<file name="inside.tmp"></file>'}<file name="readme.md"></file></directory>${filtered ? "" : '<file name="drop.tmp"></file>'}<file name="keep.txt"></file></${source === "file" ? "file" : "directory"}><report><directories>2</directories><files>${filtered ? 2 : 4}</files></report></tree>\n`);
          }
        });
      }
    }
    for (const patterns of [false, true]) {
      test(`${option} ${source} preserves ignore scope and exceptions${patterns ? " with direct patterns and pruning" : ""}`, async () => {
        const input = option === "--fromfile"
          ? "root.tmp\ndir/root.tmp\ndir/inside.tmp\ndir/drop.log\ndir/keep.log\nother/inside.tmp\ncache/secret\n"
          : "root.tmp\ndir\n\troot.tmp\n\tinside.tmp\n\tdrop.log\n\tkeep.log\nother\n\tinside.tmp\ncache\n\tsecret\n";
        const stdout = await run(option, source, input, "/root.tmp\ndir/inside.tmp\n!dir/inside.tmp\ncache/\n*.log\n!dir/keep.log\n",
          ["--gitfile", "rules.ignore", "-Ji", ...(patterns ? ["-I", "inside.tmp", "-P", "*.tmp", "--prune"] : [])]);
        assert.deepEqual(JSON.parse(stdout), [
          { type: source === "file" ? "file" : "directory", name: source === "file" ? "list.txt" : ".", contents: [
            { type: "directory", name: "dir", contents: [
              ...(!patterns ? [{ type: "file", name: "inside.tmp" }, { type: "file", name: "keep.log" }] : []),
              { type: "file", name: "root.tmp" },
            ] },
            ...(!patterns ? [{ type: "directory", name: "other", contents: [{ type: "file", name: "inside.tmp" }] }] : []),
          ] },
          { type: "report", directories: patterns ? 2 : 3, files: patterns ? 1 : 4 },
        ]);
      });
    }
  }
}
