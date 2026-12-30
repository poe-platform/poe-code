import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { createTreeCommand } from "./index.js";

// Tree 2.2.1 preserves the operand kind but counts/traverses the synthetic root.
for (const mode of ["--fromfile", "--fromtabfile"]) {
  for (const operands of [[], ["."], ["listing"], ["./listing"], ["alias"], ["listing", "alias"]]) {
    for (const flags of [["-F"], ["-Q", "-F"], ["-f", "-F"], ["-J"], ["-X"], ["-F", "--prune", "-P", "missing"]]) {
      test(`path-list root kind: ${mode} ${flags.join(" ")} ${operands.join(" ") || "stdin"}`, async t => {
        const fs = createMemoryFuseFileSystem();
        t.after(() => fs.destroy());
        const input = mode === "--fromfile" ? "dir/child\nleaf\n" : "dir\n\tchild\nleaf\n";
        await writeFuseFile(fs, "/listing", new TextEncoder().encode(input));
        await symlinkFusePath(fs, "listing", "/alias");
        const lookup = fs.lookup.bind(fs);
        fs.lookup = async (parent, name, options) => {
          assert.ok(operands.some(operand => operand !== ".") && ["listing", "alias"].includes(Buffer.from(name).toString()),
            "only input operands may be looked up, never listed descendants or stdin");
          return lookup(parent, name, options);
        };
        let stdout = "", stderr = "";
        const result = await createTreeCommand().execute({
          command: "tree", args: [mode, "--charset=ASCII", ...flags, ...operands], cwd: "/", env: { LC_ALL: "C" },
          fs, stdin: toByteSource(input), signal: new AbortController().signal,
          stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        assert.equal(result.exitCode, 0);
        assert.equal(stderr, "");
        const roots = operands.length ? operands : ["."];
        const filtered = flags.includes("--prune");
        const directories = roots.length * (filtered ? 1 : 2), files = filtered ? 0 : roots.length * 2;
        const kind = (root: string) => root === "." ? "directory" : root === "alias" ? "link" : "file";
        if (flags.includes("-J")) {
          assert.deepEqual(JSON.parse(stdout), [
            ...roots.map(name => ({ type: kind(name), name, contents: [
              { type: "directory", name: "dir", contents: [{ type: "file", name: "child" }] },
              { type: "file", name: "leaf" },
            ] })),
            { type: "report", directories, files },
          ]);
        } else if (flags.includes("-X")) {
          assert.equal(stdout, '<?xml version="1.0" encoding="ASCII"?>\n<tree>\n' + roots.map(root =>
            `  <${kind(root)} name="${root}">\n    <directory name="dir">\n      <file name="child"></file>\n    </directory>\n    <file name="leaf"></file>\n  </${kind(root)}>\n`).join("") +
            `  <report>\n    <directories>${directories}</directories>\n    <files>${files}</files>\n  </report>\n</tree>\n`);
        } else {
          const quote = (name: string) => flags.includes("-Q") ? `"${name}"` : name;
          assert.equal(stdout, roots.map(root => {
            const prefix = flags.includes("-f") ? `${root}/` : "";
            return `${quote(root)}${root === "." ? "/" : root === "alias" ? "@" : ""}\n` + (filtered ? "" :
              `|-- ${quote(`${prefix}dir`)}/\n|   \`-- ${quote(`${prefix}${prefix ? "dir/" : ""}child`)}\n\`-- ${quote(`${prefix}leaf`)}\n`);
          }).join("") + `\n${directories} ${directories === 1 ? "directory" : "directories"}, ${files} files\n`);
        }
      });
    }
  }
}
