import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource, type ByteSource, type CommandContext } from "safe-bash-contracts";
import { createXmllintCommand } from "./index.js";

for (const encoding of ["UTF-32BE", "UTF-16LE", "UTF-16BE", "UTF-16", "UTF-8"]) {
  for (const input of ["file", 1, 3] as const) for (const stored of [false, true]) {
    test(`xmllint reads back ${encoding} (input=${input}, stored=${stored})`, async () => {
      const fs = createMemoryFuseFileSystem();
      const command = createXmllintCommand();
      const value = "café Ł € 日本 😀";
      const xml = `<r>${value}</r>`;
      async function run(args: string[], stdin: ByteSource) {
        const chunks: Uint8Array[] = [];
        let errors = "";
        const context: CommandContext = {
          ...createCommandArguments(args), command: "xmllint", cwd: "/", env: {}, fs,
          signal: new AbortController().signal, stdin,
          stdout: { async write(bytes) { chunks.push(bytes.slice()); } },
          stderr: { async write(bytes) { errors += new TextDecoder().decode(bytes); } },
        };
        assert.equal((await command.execute(context)).exitCode, 0, errors);
        assert.equal(errors, "");
        return Buffer.concat(chunks);
      }
      try {
        assert.equal((await run(["--encode", encoding, "--output", "/encoded.xml", "-"], toByteSource(xml))).length, 0);
        const bytes = await readFuseFile(fs, "/encoded.xml");
        let expected = Buffer.from(`${encoding === "UTF-16" ? "\ufeff" : ""}<?xml version="1.0" encoding="${encoding}"?>\n${xml}\n`, encoding === "UTF-8" ? "utf8" : "utf16le");
        if (encoding === "UTF-32BE") {
          const text = `<?xml version="1.0" encoding="${encoding}"?>\n${xml}\n`;
          expected = Buffer.alloc([...text].length * 4);
          let offset = 0;
          for (const character of text) { expected.writeUInt32BE(character.codePointAt(0)!, offset); offset += 4; }
        }
        if (encoding === "UTF-16BE") expected.swap16();
        assert.deepEqual(Buffer.from(bytes), expected);
        for (const args of [["--xpath", "string(/r)"], [], ["--encode", "UTF-8"]]) {
          const stdin = input === "file" ? toByteSource("") : (async function* () {
            const reused = new Uint8Array(input);
            for (let i = 0; i < bytes.length; i += input) {
              const part = bytes.subarray(i, i + input);
              reused.set(part);
              yield reused.subarray(0, part.length);
            }
          })();
          const output = await run([...(stored ? ["--nsclean"] : []), ...args, input === "file" ? "/encoded.xml" : "-"], stdin);
          assert.deepEqual(output, args.includes("--xpath") ? Buffer.from(value + "\n")
            : args.includes("--encode") ? Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>\n${xml}\n`) : expected);
        }
      } finally { await fs.destroy(); }
    });
  }
}
