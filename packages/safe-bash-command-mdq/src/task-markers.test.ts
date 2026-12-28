import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts/io";
import { createMdqCommand, mdq } from "./index.js";

// Native mdq 0.10.0 recognizes a marker followed by a continuation in the
// same paragraph, but does not join separate paragraphs to make a task.
const fixtures = [
  { name: "LF continuation", input: "- [ ]\n  Task text\n", checked: false },
  { name: "spaces before continuation", input: "- [ ]  \n  Task text\n", checked: false },
  { name: "CRLF checked continuation", input: "- [x]\r\n  Task text\r\n", checked: true },
  { name: "CR uppercase continuation", input: "- [X]\r  Task text\r", checked: true },
  { name: "tab marker", input: "- [\t] Task text\n", checked: false },
  { name: "tab marker continuation", input: "- [\t]\n  Task text\n", checked: false },
  { name: "ordered continuation", input: "7. [ ]\n   Task text\n", checked: false, index: 7 },
  { name: "ordered checked continuation", input: "7. [x]\n   Task text\n", checked: true, index: 7 },
  { name: "quote", input: "> - [ ]\n>   Task text\n", checked: false },
  { name: "section", input: "# Tasks\n\n- [x]\n  Task text\n", checked: true },
  { name: "nested task", input: "- Parent\n  - [ ]\n    Task text\n", checked: false },
  { name: "emphasized continuation", input: "- [ ]\n  *Task* **text**\n", checked: false, paragraph: "_Task_ **text**" },
  { name: "one line", input: "- [ ] Task text\n", checked: false },
  { name: "one line checked", input: "- [x]\tTask text\n", checked: true },
  { name: "empty marker", input: "- [ ]\n" },
  { name: "empty marker with spaces", input: "- [ ]  \n" },
  { name: "blank paragraph", input: "- [ ]\n\n  Task text\n" },
  { name: "nested list is not continuation", input: "- [ ]\n  - Task text\n" },
  { name: "missing separator", input: "- [ ]Task text\n" },
  { name: "NBSP marker", input: "- [\u00a0] Task text\n" },
  { name: "control marker", input: "- [\v] Task text\n" },
  { name: "non-task", input: "- Task text\n" }
];

for (const fixture of fixtures) for (const marker of ["?", " ", "x"]) for (const route of ["stdin", "file", "sdk"]) {
  test(`task ${fixture.name} [${marker}] (${route})`, async () => {
    const fs = createMemoryFuseFileSystem();
    const input = new TextEncoder().encode(fixture.input);
    try {
      if (route !== "stdin") await writeFuseFile(fs, "/input.md", input);
      const selector = `${fixture.index === undefined ? "-" : "1."} [${marker}]`;
      const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
      const context = {
        command: "mdq", args: ["-o", "json", "--", selector, ...(route === "file" ? ["input.md"] : [])],
        cwd: "/", env: {}, fs, signal: new AbortController().signal,
        stdin: toByteSource(route === "stdin" ? input : new Uint8Array()),
        stdout: { async write(bytes: Uint8Array) { stdout.push(Uint8Array.from(bytes)); } },
        stderr: { async write(bytes: Uint8Array) { stderr.push(Uint8Array.from(bytes)); } }
      };
      const result = route === "sdk"
        ? await mdq(context, { output: "json", selectors: selector, files: ["input.md"] })
        : await createMdqCommand().execute(context);
      const matches = fixture.checked !== undefined && (marker === "?" || fixture.checked === (marker === "x"));
      const items = matches ? [{ list: [{ item: [{ paragraph: fixture.paragraph ?? "Task text" }],
        ...(fixture.index === undefined ? {} : { index: fixture.index }), checked: fixture.checked }] }] : [];
      assert.equal(result.exitCode, matches ? 0 : 1);
      assert.equal(Buffer.concat(stdout).toString(), JSON.stringify({ items }));
      assert.equal(Buffer.concat(stderr).toString(), "");
    } finally {
      await fs.destroy();
    }
  });
}

for (const [selector, items] of [
  ["- [?]", [{ paragraph: "First", checked: false }, { paragraph: "**Second**", checked: true }, { paragraph: "Third", checked: false }]],
  ["- [ ]", [{ paragraph: "First", checked: false }, { paragraph: "Third", checked: false }]],
  ["- [x]", [{ paragraph: "**Second**", checked: true }]],
  ["-", [{ paragraph: "Ordinary" }]]
] as const) {
  test(`mixed checklist preserves order and classification (${selector})`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
      const result = await createMdqCommand().execute({
        command: "mdq", args: ["-o", "json", "--", selector], cwd: "/", env: {}, fs,
        signal: new AbortController().signal,
        stdin: toByteSource(new TextEncoder().encode("- [ ] First\n- [x]\n  **Second**\n- Ordinary\n- [\t] Third\n")),
        stdout: { async write(bytes) { stdout.push(Uint8Array.from(bytes)); } },
        stderr: { async write(bytes) { stderr.push(Uint8Array.from(bytes)); } }
      });
      assert.equal(result.exitCode, 0);
      assert.equal(Buffer.concat(stdout).toString(), JSON.stringify({ items: items.map(item => ({ list: [{
        item: [{ paragraph: item.paragraph }], ...("checked" in item ? { checked: item.checked } : {})
      }] })) }));
      assert.equal(Buffer.concat(stderr).toString(), "");
    } finally {
      await fs.destroy();
    }
  });
}
