import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { RustWasmBash } from "./index.js";
import { Shell, agentCommands } from "@poe-platform/safe-bash";

for (const runtime of ["TypeScript", "Rust"]) for (const input of ["stdin", "file"]) {
  for (const [xml, query, expected] of [
    ["<r/>", "count(//.)", "2\n"],
    [" \n<!--a-->\n<r/>\n<?b c?>\n", "count(//.)", "4\n"],
    [" \n<!--a-->\n<r/>\n<?b c?>\n", "/", '<?xml version="1.0" encoding="UTF-8"?>\n<!--a-->\n<r/>\n<?b c?>\n\n'],
    ["<!--before--><r/>", "count(//.)", "3\n"],
    ["<r/><?after done?>", "count(//.)", "3\n"],
    ["<!--before--><r/><?after done?>", "count(//.)", "4\n"],
    ["<r><!--inside--><?pi body?></r>", "count(//.)", "4\n"],
    ['<?xml version="1.0"?><!--a--><?b c?><r/><!--d--><?e f?>', "count(//.)", "6\n"],
    ["<!--a--><?b c?><r/><!--d--><?e f?>", "count(/node()/parent::node())", "1\n"],
    ["<!--a--><?b c?><r/><!--d--><?e f?>", "count(/descendant::node())", "5\n"],
    ["<!--a--><?b c?><r/><!--d--><?e f?>", "/node()", "<!--a-->\n<?b c?>\n<r/>\n<!--d-->\n<?e f?>\n"],
    ["<!--a--><?b c?><r/><!--d--><?e f?>", "/r", "<r/>\n"],
    ["<!--a--><r/><?b c?>", "/", '<?xml version="1.0" encoding="UTF-8"?>\n<!--a-->\n<r/>\n<?b c?>\n\n'],
    ["<!--a--><?b c?><r/><!--d--><?e f?>", "/r/preceding-sibling::node()[1]", "<?b c?>\n"],
    ["<!--a--><?b c?><r/><!--d--><?e f?>", "/r/following-sibling::node()[1]", "<!--d-->\n"],
  ]) test(`${runtime} ${input} document nodes: ${xml} ${query}`, { skip: runtime === "Rust" && !WebAssembly.Suspending }, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = runtime === "Rust" ? new RustWasmBash({ fs, forceNative: true }) : new Shell({ fs: fs }).use(agentCommands());
    try {
      await writeFuseFile(fs, "/document.xml", new TextEncoder().encode(xml));
      const result = await shell.exec(`xmllint --xpath '${query}' ${input === "stdin" ? "-" : "/document.xml"}`, { stdin: xml });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, expected);
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/document.xml")), xml);
      if (runtime === "Rust") assert.equal(shell._companion, null);
    } finally { await shell.dispose(); }
  });
}
