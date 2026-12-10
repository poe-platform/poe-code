import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { CommandRegistry, createCommandArguments, toByteSource, type CommandContext } from "safe-bash-contracts";
import { createXmllintCommand, xmllintCommands } from "./index.js";

test("xmllint selects the whole document with the root XPath", async () => {
  const fs = createMemoryFuseFileSystem();
  const core = fs;
  await writeFuseFile(fs, "/f.xml", new TextEncoder().encode("<r><a>1</a></r>\n"));
  let output = "", errors = "";
  const context: CommandContext = {
    ...createCommandArguments(["--xpath", "/", "f.xml"]),
    command: "xmllint", cwd: "/", env: {}, fs: core,
    signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write(bytes) { output += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { errors += new TextDecoder().decode(bytes); } },
  };
  assert.equal((await createXmllintCommand().execute(context)).exitCode, 0, errors);
  assert.equal(output, '<?xml version="1.0" encoding="UTF-8"?>\n<r><a>1</a></r>\n\n');
  assert.equal(errors, "");
});

for (const little of [true, false]) for (const args of [[], ["--format"], ["--encode", "UTF-8"], ["--c14n"], ["--exc-c14n"], ["--noout"], ["--xpath", "string(/r)"]]) {
  test(`xmllint reads UTF-16 input (little=${little}, args=${args})`, async () => {
    const xml = '<?xml version="1.0" encoding="UTF-16"?><r>é😀</r>';
    const input = Buffer.from('\ufeff' + xml, "utf16le");
    if (!little) input.swap16();
    const chunks: Uint8Array[] = [];
    let errors = "";
    const context: CommandContext = {
      ...createCommandArguments(args), command: "xmllint", cwd: "/", env: {},
      fs: createMemoryFuseFileSystem(), signal: new AbortController().signal, stdin: toByteSource(input),
      stdout: { async write(bytes) { chunks.push(bytes.slice()); } },
      stderr: { async write(bytes) { errors += new TextDecoder().decode(bytes); } },
    };
    assert.equal((await createXmllintCommand().execute(context)).exitCode, 0, errors);
    const expected = args.includes("--noout") ? Buffer.alloc(0)
      : args.includes("--xpath") ? Buffer.from("é😀\n")
      : args.some(arg => arg.includes("c14n")) ? Buffer.from("<r>é😀</r>")
      : args.includes("--encode") ? Buffer.from('<?xml version="1.0" encoding="UTF-8"?>\n<r>é😀</r>\n')
      : Buffer.from('\ufeff<?xml version="1.0" encoding="UTF-16"?>\n<r>é😀</r>\n', "utf16le");
    assert.deepEqual(Buffer.concat(chunks), expected);
    assert.equal(errors, "");
  });
}

test("xmllint chooses the declared output encoding separately for each file", async () => {
  const fs = createMemoryFuseFileSystem();
  const core = fs;
  const utf16 = '<?xml version="1.0" encoding="UTF-16"?>\n<r>é😀</r>\n';
  const utf8 = '<?xml version="1.0" encoding="UTF-8"?>\n<r>é😀</r>\n';
  await writeFuseFile(fs, "/utf16.xml", Buffer.from('\ufeff' + utf16, "utf16le"));
  await writeFuseFile(fs, "/utf8.xml", Buffer.from(utf8));
  const chunks: Uint8Array[] = [];
  let errors = "";
  const context: CommandContext = {
    ...createCommandArguments(["/utf16.xml", "/utf8.xml", "/utf16.xml"]),
    command: "xmllint", cwd: "/", env: {}, fs: core,
    signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write(bytes) { chunks.push(bytes.slice()); } },
    stderr: { async write(bytes) { errors += new TextDecoder().decode(bytes); } },
  };
  assert.equal((await createXmllintCommand().execute(context)).exitCode, 0, errors);
  assert.deepEqual(Buffer.concat(chunks), Buffer.concat([
    Buffer.from('\ufeff' + utf16, "utf16le"), Buffer.from(utf8), Buffer.from('\ufeff' + utf16, "utf16le"),
  ]));
  assert.equal(errors, "");
});
for (const [declarationEncoding, maxInputBytes, expectedCode] of [["UTF-8", Infinity, 1], ["UTF-16", 10, 5]] as const) {
  test(`UTF-16 input enforces declaration and byte limits (${declarationEncoding}, ${maxInputBytes})`, async () => {
    let errors = "";
    const context: CommandContext = {
      ...createCommandArguments(["--c14n"]), command: "xmllint", cwd: "/", env: {},
      fs: createMemoryFuseFileSystem(), signal: new AbortController().signal,
      stdin: toByteSource(Buffer.from(`\ufeff<?xml version="1.0" encoding="${declarationEncoding}"?><r/>`, "utf16le")),
      stdout: { async write() { assert.fail("invalid input must not produce output"); } },
      stderr: { async write(bytes) { errors += new TextDecoder().decode(bytes); } },
    };
    assert.equal((await createXmllintCommand({ limits: { maxInputBytes } }).execute(context)).exitCode, expectedCode, errors);
  });
}

for (const [args, input, expected] of [
  [["--xpath", '//item[@id=1]/text()'], '<root><item id="01">alpha</item><item id="2">beta</item></root>', "alpha\n"],
  [["--xpath", '//item[price=10.5]/name/text()'], '<root><item><price>10.50</price><name>alpha</name></item><item><price>11</price><name>beta</name></item></root>', "alpha\n"],
  [["--xpath", '//item[@id="1"]/text()'], '<root><item id="01">alpha</item><item id="1">beta</item></root>', "beta\n"],
  [["--xpath", '//item[@id=1 or @id="2"]/text()'], '<root><item id="1">Alpha</item><item id="2">Beta</item></root>', "Alpha\nBeta\n"],
  [["--xpath", 'boolean(//item[@price>15])'], '<root><item price="20"/></root>', "true\n"],
  [["--c14n"], '<root z="2" a="1"><item/></root>', '<root a="1" z="2"><item></item></root>']
] as const) {
  test(`zero-argument xmllint factory executes ${args[0]}`, async () => {
    let output = "", errors = "";
    const carrier = createCommandArguments(args);
    const context = {
      args: carrier.args, arguments: carrier, command: "xmllint", cwd: "/", env: {},
      fs: createMemoryFuseFileSystem(), signal: new AbortController().signal, stdin: toByteSource(input),
      stdout: { async write(bytes: Uint8Array) { output += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes: Uint8Array) { errors += new TextDecoder().decode(bytes); } },
    } as unknown as CommandContext;
    assert.equal((await createXmllintCommand().execute(context)).exitCode, 0, errors);
    assert.equal(output, expected);
  });
}

test("xmllint plugin captures the replacement policy at creation", () => {
  const options = { replace: false };
  const plugin = xmllintCommands(options);
  const commands = new CommandRegistry();
  commands.register(createXmllintCommand());
  options.replace = true;
  assert.throws(() => plugin.setup({ commands, use() {}, registerFileSystem() {} }),
    (error: unknown) => error instanceof Error && error.message.includes("Command already registered"));
});

test("retaining sinks preserve xmllint output across batch reuse", async () => {
  const values = Array.from({ length: 2500 }, (_, i) => `value-${i}`);
  const chunks: Uint8Array[] = [];
  const context = {
    args: ["--xpath", "//item/text()"], command: "xmllint", cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), signal: new AbortController().signal,
    stdin: toByteSource("<root>" + values.map(value => `<item>${value}</item>`).join("") + "</root>"),
    stdout: { async write(bytes: Uint8Array) { chunks.push(bytes); } },
    stderr: { async write() { assert.fail("unexpected diagnostic"); } },
  } as unknown as CommandContext;
  assert.equal((await createXmllintCommand().execute(context)).exitCode, 0);
  assert.equal(chunks.map(bytes => new TextDecoder().decode(bytes)).join(""), values.join("\n") + "\n");
});
