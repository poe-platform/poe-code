import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import test from "node:test";
import { agentCommands, createAgentCommands, createDuCommands, createMemoryFuseFileSystem, duCommands, Shell } from "../../../src/index.js";
import { wrapped } from "../../commands/du/helpers.js";

function deferred<Value>() {
  let resolve!: (value: Value) => void;
  const promise = new Promise<Value>(complete => { resolve = complete; });
  return { promise, resolve };
}
async function deadline<Value>(pending: Promise<Value>): Promise<Value> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try { return await Promise.race([pending, new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error("DU author observation deadline exceeded")), 3000); })]); }
  finally { clearTimeout(timer); }
}
for (const count of [0, 1]) test(`actual DU pipeline closes metadata after head ${count} without caller abort`, async () => {
  const base = createMemoryFuseFileSystem(); await mkdirFusePath(base, "/usage"); await writeFuseFile(base, "/usage/a", Buffer.from("123")); await writeFuseFile(base, "/usage/b", Buffer.from("4567"));
  const started = deferred<void>(), caller = new AbortController(); let blocked = 0, finalized = 0, active = 0;
  const fs = wrapped(base, { async lookup(parent, name, options) {
    if (new TextDecoder().decode(name) !== (count === 0 ? "usage" : "b")) return base.lookup(parent, name, options);
    blocked++; active++; started.resolve(); const signal = options!.signal!;
    return new Promise((_resolve, reject) => { signal.addEventListener("abort", () => { finalized++; active--; reject(signal.reason); }, { once: true }); });
  } });
  const shell = new Shell({ fs }).use(agentCommands()); await shell.exec(":");
  const head = createAgentCommands().find(command => command.name === "head")!;
  shell.register({ name: "head", async execute(context) { await started.promise; return head.execute(context); } }, { replace: true });
  try {
    const result = await deadline(shell.exec(`du -ab /usage | head -n${count}`, { signal: caller.signal }));
    assert.equal(result.exitCode, 0, result.stderr); assert.equal(result.stderr, ""); assert.equal(result.stdout, count ? "3\t/usage/a\n" : "");
    assert.deepEqual({ blocked, finalized, active }, { blocked: 1, finalized: 1, active: 0 }); assert.equal(caller.signal.aborted, false);
  } finally { caller.abort(new Error("author cleanup")); await shell.dispose(); }
});

test("DU redirected output survives unrelated downstream head-zero", async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/payload", Buffer.from("1234567"));
  const caller = new AbortController(), shell = new Shell({ fs: fs }).use(agentCommands());
  try {
    const result = await deadline(shell.exec("du -b /payload > /usage.txt | head -n0", { signal: caller.signal }));
    assert.equal(result.exitCode, 0, result.stderr); assert.equal(result.stderr, ""); assert.equal(result.stdout, "");
    assert.equal(Buffer.from(await readFuseFile(fs, "/usage.txt")).toString(), "7\t/payload\n"); assert.equal(caller.signal.aborted, false);
  } finally { await shell.dispose(); }
});

test("DU standalone and aggregate replacement remain explicit with limit forwarding", async () => {
  assert.deepEqual(createDuCommands().map(command => command.name), ["du"]);
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/usage"); await writeFuseFile(fs, "/usage/a", Buffer.from("a"));
  const collision = new Shell({ fs: fs }).use(duCommands()).use(agentCommands());
  try { await assert.rejects(collision.exec(":"), /already registered/u); assert.equal(collision.commands.has("echo"), false); }
  finally { await collision.dispose(); }
  const shell = new Shell({ fs: fs }).use(duCommands()).use(agentCommands({ replace: true, du: { limits: { maxEntries: 1 } } }));
  try {
    const result = await shell.exec("du -b /usage"); assert.equal(result.exitCode, 1); assert.match(result.stderr, /entry limit exceeded/u);
    const expected = [
      "gh",
      "true", "false", "echo", "pwd", "basename", "dirname", "printf", "mkdir", "touch",
      "cp", "mv", "rm", "rmdir", "ln", "readlink", "realpath", "ls", "cat", "head", "tail",
      "wc", "tee", "tr", "sort", "uniq", "cut", "grep", "test", "[", "env", "xargs", "find", "cmp", "fmt", "shuf", "numfmt",
      "sed", "awk", "jq", "rg", "base64", "base32", "xxd", "od", "sha512sum", "sha384sum", "sha256sum", "sha224sum", "sha1sum",
      "md5sum", "cksum", "gzip", "gunzip", "zcat", "zgrep", "zegrep", "zfgrep", "zdiff", "zcmp", "zless", "zmore", "bzip2", "bunzip2", "bzcat", "xz", "unxz", "xzcat", "lzma", "unlzma", "lzcat", "zstd", "unzstd", "zstdcat", "diff", "patch", "chmod", "stat", "mktemp", "truncate", "install", "tar", "zip", "unzip",
      "paste", "comm", "join", "tac", "expand", "fold", "strings", "seq", "nl", "rev", "unexpand", "split",
      "date", "sleep", "printenv", "tree", "file", "egrep", "fgrep", "rgrep", "col", "colrm", "column", "html-to-markdown", "du", "expr",
      "basenc", "trash-put", "trash-list", "trash-restore", "which", "stdbuf", "timeout", "apply_patch", "xq", "xmllint", "csplit", "pr", "tsort", "factor", "getopt", "hexdump", "hd", "iconv", "dos2unix", "unix2dos", "mdq", "xan", "bc", "sponge", "openssl", "ssh", "ssh-keygen", "gpg", "fd", "less", "more", "id", "whoami", "uname", "hostname", "nproc", "yes", "dd", "envsubst", "cal", "ncal", "pathchk", "getconf", "locale", "df", "sqlite3", "yq", "htmlq", "diff3", "exiftool", "unrtf", "mmdc", "op", "ffmpeg", "ffprobe", "soffice", "libreoffice", "pandoc", "ssconvert", "pdfinfo", "pdfunite", "pdfseparate", "pdffonts", "pdfdetach", "pdftotext", "pdftohtml", "pdfimages", "pdftoppm", "pdftocairo", "pdftk", "qpdf", "sips", "magick", "convert", "mogrify", "composite", "montage", "identify", "compare", "wkhtmltopdf", "csvclean", "csvcut", "csvformat", "csvgrep", "csvjoin", "csvjson", "csvlook", "csvpy", "csvsort", "csvsql", "csvstack", "csvstat", "in2csv", "sql2csv",
    ];
    assert.equal(expected.length, 204); assert.equal(new Set(expected).size, 204);
    assert.deepEqual(shell.commands.list().map(command => command.name).sort(), expected.sort());
    assert.equal(shell.commands.has("html-to-markdown"), true); assert.equal(shell.commands.has("expr"), true);
    for (const name of ["curl", "safejs", "node", "npm", "npx"]) assert.equal(shell.commands.has(name), false);
  } finally { await shell.dispose(); }
});
