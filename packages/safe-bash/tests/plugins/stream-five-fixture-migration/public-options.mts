import assert from "node:assert/strict";
import {
  agentCommands, createAgentCommands, createMemoryFuseFileSystem, readFuseFile, Shell,
  createStreamFormatCommands, streamFormatCommands, createSplitCommands, splitCommands,
  type AgentCommandsOptions, type StreamFormatCommandsOptions, type StreamFormatLimits,
  type SplitCommandsOptions, type SplitLimits,
} from "@poe-platform/safe-bash";
import {
  createStreamFormatCommands as formatFactory, streamFormatCommands as formatPlugin,
  type StreamFormatCommandsOptions as SubpathFormatOptions, type StreamFormatLimits as SubpathFormatLimits,
} from "@poe-platform/safe-bash/commands/stream-format";
import {
  createSplitCommands as splitFactory, splitCommands as splitPlugin,
  type SplitCommandsOptions as SubpathSplitOptions, type SplitLimits as SubpathSplitLimits,
} from "@poe-platform/safe-bash/commands/split";

const formatLimits: Partial<StreamFormatLimits> = { maxInputBytes: 1024 * 1024 };
const subpathFormatLimits: Partial<SubpathFormatLimits> = formatLimits;
const formatOptions: StreamFormatCommandsOptions = { limits: subpathFormatLimits };
const subpathFormatOptions: SubpathFormatOptions = formatOptions;
const splitLimits: Partial<SplitLimits> = { maxFiles: 128 };
const subpathSplitLimits: Partial<SubpathSplitLimits> = splitLimits;
const splitOptions: SplitCommandsOptions = { limits: subpathSplitLimits };
const subpathSplitOptions: SubpathSplitOptions = splitOptions;
const aggregate: AgentCommandsOptions = { streamFormat: subpathFormatOptions, split: subpathSplitOptions };
const formatReplaceTopLevel: "replace" extends keyof NonNullable<AgentCommandsOptions["streamFormat"]> ? false : true = true;
const splitReplaceTopLevel: "replace" extends keyof NonNullable<AgentCommandsOptions["split"]> ? false : true = true;
assert.equal(formatReplaceTopLevel, true);
assert.equal(splitReplaceTopLevel, true);
assert.equal(createStreamFormatCommands, formatFactory);
assert.equal(streamFormatCommands, formatPlugin);
assert.equal(createSplitCommands, splitFactory);
assert.equal(splitCommands, splitPlugin);
assert.deepEqual(formatFactory(formatOptions).map(command => command.name), ["seq", "nl", "rev", "unexpand"]);
assert.deepEqual(splitFactory(splitOptions).map(command => command.name), ["split"]);
const expectedNames = [
  "gh", "trash-put", "trash-list", "trash-restore", "true", "false", "echo", "pwd", "basename", "dirname", "printf", "mkdir", "touch", "cp",
  "mv", "rm", "rmdir", "ln", "readlink", "realpath", "ls", "cat", "head", "tail", "wc", "tee", "tr", "sort", "uniq", "cut", "grep", "test", "[",
  "cmp", "fmt", "shuf", "numfmt", "env", "xargs", "find", "sed", "awk", "jq", "rg", "base64", "base32", "basenc", "xxd", "od", "sha512sum",
  "sha384sum", "sha256sum", "sha224sum", "sha1sum", "md5sum", "cksum", "sum", "gzip", "gunzip", "zcat", "zgrep", "zegrep", "zfgrep", "zdiff", "zcmp",
  "zless", "zmore", "bzip2", "bunzip2", "bzcat", "xz", "unxz", "xzcat", "lzma", "unlzma", "lzcat", "zstd", "unzstd", "zstdcat", "dd", "diff",
  "patch", "chmod", "stat", "mktemp", "truncate", "install", "tar", "zip", "unzip", "paste", "comm", "join", "tac", "expand", "fold", "strings",
  "seq", "nl", "rev", "unexpand", "split", "date", "sleep", "printenv", "tree", "file", "egrep", "fgrep", "rgrep", "col", "colrm", "column",
  "html-to-markdown", "du", "expr", "which", "stdbuf", "timeout", "apply_patch", "xq", "xmllint", "csplit", "pr", "tsort", "factor", "getopt",
  "hexdump", "hd", "iconv", "dos2unix", "unix2dos", "mdq", "xan", "bc", "sponge", "openssl", "ssh", "ssh-keygen", "gpg", "fd", "less", "more",
  "id", "whoami", "uname", "hostname", "nproc", "yes", "envsubst", "cal", "ncal", "pathchk", "getconf", "locale", "df", "sqlite3", "yq", "htmlq",
  "diff3", "exiftool", "unrtf", "mmdc", "op", "ffmpeg", "ffprobe", "soffice", "libreoffice", "pandoc", "ssconvert", "pdfinfo", "pdfunite",
  "pdfseparate", "pdffonts", "pdfdetach", "pdftotext", "pdftohtml", "pdfimages", "pdftoppm", "pdftocairo", "pdftk", "qpdf", "sips", "magick",
  "convert", "mogrify", "composite", "montage", "identify", "compare", "wkhtmltopdf", "csvclean", "csvcut", "csvformat", "csvgrep", "csvjoin",
  "csvjson", "csvlook", "csvpy", "csvsort", "csvsql", "csvstack", "csvstat", "in2csv", "sql2csv",
];
assert.deepEqual(createAgentCommands(aggregate).map(command => command.name), expectedNames);
assert.equal(createAgentCommands(aggregate).length, expectedNames.length);
assert.equal(createAgentCommands(aggregate).at(115)?.name, "expr");

const instance = new Shell({ fs: createMemoryFuseFileSystem() }).use(agentCommands(aggregate));
try {
  const result = await instance.exec("seq 2 | split -l1; cat xaa xab");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "1\n2\n");
  assert.deepEqual(instance.commands.list().map(command => command.name), expectedNames);
  assert.equal(instance.commands.list().length, expectedNames.length);
} finally { await instance.dispose(); }

const standaloneFormat = new Shell({ fs: createMemoryFuseFileSystem() }).use(formatPlugin(formatOptions));
try {
  const result = await standaloneFormat.exec("seq 2 | rev | nl -ba | unexpand");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(standaloneFormat.commands.list().length, 4);
  assert.equal(standaloneFormat.commands.has("split"), false);
} finally { await standaloneFormat.dispose(); }
const fs = createMemoryFuseFileSystem();
const standaloneSplit = new Shell({ fs }).use(splitPlugin(splitOptions));
try {
  const result = await standaloneSplit.exec("split -b2", { stdin: "abc" });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(standaloneSplit.commands.list().length, 1);
  assert.equal(Buffer.from(await readFuseFile(fs, "/xaa")).toString(), "ab");
  assert.equal(Buffer.from(await readFuseFile(fs, "/xab")).toString(), "c");
} finally { await standaloneSplit.dispose(); }
const resolutions = Object.fromEntries(["@poe-platform/safe-bash", "@poe-platform/safe-bash/commands/stream-format", "@poe-platform/safe-bash/commands/split"].map(name => [name, import.meta.resolve(name)]));
for (const resolution of Object.values(resolutions)) assert.ok(resolution.includes("/consumer/node_modules/@poe-platform/safe-bash/dist/safe-bash/"), resolution);
console.log(JSON.stringify({ resolutions, defaultCount: expectedNames.length, standaloneFormatCount: 4, standaloneSplitCount: 1, aggregatePipeline: "1\n2\n", formatReplaceTopLevel, splitReplaceTopLevel }));
