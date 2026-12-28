import assert from "node:assert/strict";
import { it } from "node:test";
import { runPdfseparateCli } from "./index.js";

// Poppler 24.08.0: utils/pdfseparate.cc, utils/parseargs.cc and poppler-config.h.
const version = `pdfseparate version 24.08.0
Copyright 2005-2024 The Poppler Developers - http://poppler.freedesktop.org
Copyright 1996-2011, 2022 Glyph & Cog, LLC
`;
const usage = `${version}Usage: pdfseparate [options] <PDF-sourcefile> <PDF-pattern-destfile>
  -f <int>       : first page to extract
  -l <int>       : last page to extract
  -v             : print copyright and version info
  -h             : print usage information
  -help          : print usage information
  --help         : print usage information
  -?             : print usage information
`;

for (const args of [["-v"], ["--version"]]) {
  it(`prints the complete version banner for ${args[0]}`, async () => {
    const files = new Map<string, Uint8Array>();
    assert.deepEqual(await runPdfseparateCli(args, files), { exitCode: 0, stdout: "", stderr: version });
    assert.equal(files.size, 0);
  });
}
for (const flag of ["-f", "-l"]) {
  for (const token of ["+", "++2", "+-2", "-+2", "+2x", "+2.0", "+2e0", "+9007199254740992"]) {
    it(`prints usage for invalid ${flag} ${token} without changing files`, async () => {
      const files = new Map([["in.pdf", new Uint8Array([1, 2, 3])]]), original = new Map(files);
      assert.deepEqual(await runPdfseparateCli([flag, token, "in.pdf", "page-%d.pdf"], files), { exitCode: 99, stdout: "", stderr: usage });
      assert.deepEqual(files, original);
    });
  }
}
for (const args of [["-h"], ["-help"], ["--help"], ["-?"], [], ["in.pdf"], ["--bad"], ["-f"], ["-f", "bad", "in.pdf", "out.pdf"]]) {
  it(`prints the complete usage diagnostic for ${JSON.stringify(args)}`, async () => {
    const files = new Map<string, Uint8Array>();
    assert.deepEqual(await runPdfseparateCli(args, files), {
      exitCode: ["-h", "-help", "--help", "-?"].includes(args[0]!) ? 0 : 99,
      stdout: "", stderr: usage,
    });
    assert.equal(files.size, 0);
  });
}
