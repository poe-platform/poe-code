import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} yq keeps each selected node's quote style`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({cwd: "/", forceNative: true});
  else {
    const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
    shell = new Shell({fs: createMemoryFuseFileSystem()}).use(agentCommands());
  }
  const document = 'plain: same\nsingle: \'same\'\ndouble: "same"\nseq:\n  - plain\n  - \'single\'\n  - "double"\n';
  try {
    for (const [input, expression, expected] of [
      ['"root"\n', '.', '"root"\n'],
      ["'it''s λ'\n", '.', "'it''s λ'\n"],
      [document, '.', document],
      [document, '.single', "'same'\n"],
      [document, '.double', '"same"\n'],
      [document, '.plain', 'same\n'],
      [document, '.seq', '- plain\n- \'single\'\n- "double"\n'],
      [document, '.seq[]', 'plain\n\'single\'\n"double"\n'],
      [document, '.seq[-1]', '"double"\n'],
      [document, '.seq[1:]', '- \'single\'\n- "double"\n'],
      [document, '.seq[]?', 'plain\n\'single\'\n"double"\n'],
      [document, '.single?', "'same'\n"],
      [document, '.seq | .[1]', "'single'\n"],
      [document, '[.double,.plain,.single]', '- "same"\n- same\n- \'same\'\n'],
      [document, '.double | select(. == "same")', '"same"\n'],
      [document, '.double as $v | $v', '"same"\n'],
      [document, '.single + "tail"', "'sametail'\n"],
      ['{a: \'one\', b: "two"}\n', '.[]', '\'one\'\n"two"\n'],
      ['[plain, \'one\', "two"]\n', '.[]', 'plain\n\'one\'\n"two"\n'],
      ['outer:\n  "a.b": \'one\'\n', '.outer["a.b"]', "'one'\n"],
    ]) {
      const command = `yq --unwrapScalar=false '${expression.replaceAll("'", "'\\''")}'`;
      const result = await shell.exec(command, {stdin: input});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, expected, ""], command);
    }
    await shell.exec('cat > /doc.yml', {stdin: "a: 'same'\n"});
    for (const [flags, expected] of [["", '"plain"\n'], ["-pjson", "plain\n"]]) {
      const result = await shell.exec(`yq ${flags} -oyaml --unwrapScalar=false .a`, {stdin: '{"a":"plain"}'});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, expected, ""]);
    }
    for (const [flags, expected] of [["", "same\n"], ["--unwrapScalar=false", "'same'\n"], ["--unwrapScalar=false -0", "'same'\0"], ["--unwrapScalar=false -P", "same\n"], ["-ojson", '"same"\n']]) {
      const result = await shell.exec(`yq ${flags} .a /doc.yml`);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, expected, ""]);
    }
    assert.equal((await shell.exec(`yq --unwrapScalar=false -s '"piece"' .a /doc.yml; cat /piece.yml`)).stdout, "'same'\n");
    assert.equal((await shell.exec(`yq -i '.a = "new"' /doc.yml; cat /doc.yml`)).stdout, "a: 'new'\n");
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
