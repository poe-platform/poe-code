// Forty real invocations, each exercised in twenty-five different shell contexts.
// Expectations are authored here, independently of the analyzer.
const invocations = [
  ['curl', 'curl -fsSL https://example.com/data'],
  ['wget', 'wget -q -O page.html https://example.com'],
  ['jq', "jq -r '.items[].name' data.json"],
  ['yq', "yq '.services' compose.yml"],
  ['git', 'git -C project status --short'],
  ['rg', "rg -n --glob '*.ts' TODO src"],
  ['grep', "grep -F 'needle' input.txt"],
  ['sort', 'sort -t : -k 2,2n records.txt'],
  ['uniq', 'uniq -c sorted.txt'],
  ['cut', 'cut -d , -f 1,3 data.csv'],
  ['tr', "tr '[:lower:]' '[:upper:]'"],
  ['head', 'head -n 20 notes.txt'],
  ['tail', 'tail -c 100 log.txt'],
  ['wc', 'wc -l words.txt'],
  ['cat', 'cat -- first.txt second.txt'],
  ['diff', 'diff -u before.txt after.txt'],
  ['cmp', 'cmp -s original.bin copy.bin'],
  ['comm', 'comm -12 left.txt right.txt'],
  ['join', 'join -t , -1 1 -2 2 a.csv b.csv'],
  ['paste', "paste -d ',' a.txt b.txt"],
  ['ls', 'ls -la -- directory'],
  ['find', "find . -type f -name '*.md'"],
  ['du', 'du -sh directory'],
  ['df', 'df -h .'],
  ['file', 'file --mime-type image.png'],
  ['stat', "stat -c '%s' archive.tar"],
  ['readlink', 'readlink -f link'],
  ['realpath', 'realpath --relative-to=. file.txt'],
  ['basename', 'basename /path/file.txt .txt'],
  ['dirname', 'dirname /path/file.txt'],
  ['mkdir', 'mkdir -p output/assets'],
  ['cp', 'cp -R source destination'],
  ['mv', 'mv -- old-name new-name'],
  ['rm', 'rm -f -- obsolete.txt'],
  ['tar', 'tar -czf archive.tar.gz input'],
  ['gzip', 'gzip -dc archive.gz'],
  ['unzip', 'unzip -l archive.zip'],
  ['sha256sum', 'sha256sum artifact.bin'],
  ['ffmpeg', 'ffmpeg -i input.wav -ar 16000 output.wav'],
  ['pandoc', 'pandoc input.md -o output.html'],
] as const;

interface Context {
  name: string;
  wrap: (source: string) => string;
  extra?: string[];
}

const contexts: Context[] = [
  { name: 'direct', wrap: s => s },
  { name: 'environment assignment', wrap: s => `LC_ALL=C ${s}` },
  { name: 'output redirection', wrap: s => `${s} > output.txt 2>&1` },
  { name: 'input redirection', wrap: s => `${s} < input.txt` },
  { name: 'pipeline', wrap: s => `${s} | tee output.txt`, extra: ['tee'] },
  { name: 'and list', wrap: s => `test -f input.txt && ${s}` },
  { name: 'or list', wrap: s => `false || ${s}` },
  { name: 'if body', wrap: s => `if test -n "$READY"; then ${s}; fi` },
  { name: 'else body', wrap: s => `if false; then :; else ${s}; fi` },
  { name: 'while body', wrap: s => `while test -n "$READY"; do ${s}; break; done` },
  { name: 'until body', wrap: s => `until test -f done; do ${s}; break; done` },
  { name: 'for body', wrap: s => `for item in first second; do ${s}; done` },
  { name: 'arithmetic for', wrap: s => `for ((i=0; i<2; i++)); do ${s}; done` },
  { name: 'case arm', wrap: s => `case "$MODE" in run) ${s};; *) :;; esac` },
  { name: 'subshell', wrap: s => `(${s})` },
  { name: 'group', wrap: s => `{ ${s}; }` },
  { name: 'function body', wrap: s => `work() { ${s}; }; work` },
  { name: 'dollar substitution', wrap: s => `result=$(${s})` },
  { name: 'backtick substitution', wrap: s => 'result=`' + s + '`' },
  { name: 'process substitution', wrap: s => `cat <(${s})`, extra: ['cat'] },
  { name: 'heredoc expansion', wrap: s => `cat <<EOF\n$(${s})\nEOF`, extra: ['cat'] },
  { name: 'parameter fallback', wrap: s => `printf '%s' "\${RESULT:-$(${s})}"` },
  { name: 'env and timeout', wrap: s => `env MODE=test timeout 5 ${s}`, extra: ['env', 'timeout'] },
  { name: 'literal shell', wrap: s => `bash -c '${s.split("'").join("'\\''")}'`, extra: ['bash'] },
  { name: 'negated pipeline', wrap: s => `! ${s}` },
];

export const corpus = contexts.flatMap(context => invocations.map(([tool, source]) => ({
  name: `${context.name}: ${source}`,
  source: context.wrap(source),
  tools: [...new Set([tool, ...context.extra ?? []])].sort(),
})));
