import assert from 'node:assert/strict';
import { test } from 'node:test';
import { analyzeShell } from '../src/index.js';

const exact: [string, string[]][] = [
  ["'cu'rl x", ['curl']], ['c\\url x', ['curl']], ['"curl" x', ['curl']],
  ['# curl x\necho "wget"', []],
  ["echo '$(curl x)'", []], ['echo "$(curl x)"', ['curl']],
  ['echo `curl x`', ['curl']], ['echo "$(echo `curl x`)"', ['curl']],
  ["cat <<'END'\n$(curl x)\nEND", ['cat']], ['cat <<END\n$(curl x)\nEND', ['cat', 'curl']],
  ['cat <<<"$(curl x)"', ['cat', 'curl']], ['echo x >"$(curl x)"', ['curl']],
  ['[[ $(curl x) == ok ]]', ['curl']], ['(( x=$(curl x) ))', ['curl']],
  ['case $(curl x) in *) wget x;; esac', ['curl', 'wget']],
  ['f() { curl x; }; f', ['curl']], ['function f { curl x; }; f', ['curl']],
  ['f() { f; curl x; }; f', ['curl']],
  ['env -u TOKEN curl x', ['curl', 'env']], ['env --unset=TOKEN curl x', ['curl', 'env']],
  ['env -i FOO=bar curl x', ['curl', 'env']],
  ['timeout -k 1 -s TERM 5 curl x', ['curl', 'timeout']],
  ['timeout --signal=TERM 5 curl x', ['curl', 'timeout']],
  ['nice -n 5 curl x', ['curl', 'nice']], ['nohup curl x', ['curl', 'nohup']],
  ['stdbuf -oL -e0 curl x', ['curl', 'stdbuf']],
  ['sudo -u root -n curl x', ['curl', 'sudo']], ['sudo FOO=bar curl x', ['curl', 'sudo']],
  ['env timeout 1 nice -n 5 curl x', ['curl', 'env', 'nice', 'timeout']],
  ['command curl x', ['curl']], ['command -p curl x', ['curl']],
  ['command -v curl wget', []], ['command -pv curl', []], ['type -a curl', []],
  ['exec -a other curl x', ['curl']], ['exec -cl curl x', ['curl']],
  ["env eval 'curl x'", ['env', 'eval']],
  ["find . -exec curl '{}' \\;", ['curl', 'find']],
  ["find . -exec echo '{}' \\; -exec curl x \\;", ['curl', 'echo', 'find']],
  ['xargs -0 -n 1 curl', ['curl', 'xargs']], ['xargs', ['echo', 'xargs']],
  ['xargs -I{} curl {}', ['curl', 'xargs']],
  ["bash -eu -c 'curl x'", ['bash', 'curl']], ["sh -c 'curl x'", ['curl', 'sh']],
  ["bash -o pipefail -c 'curl x | jq .'", ['bash', 'curl', 'jq']],
  ["eval 'curl x'", ['curl']], ["eval 'cu' 'x'", ['cu']],
  ["trap 'curl x' EXIT", ['curl']], ['trap - EXIT', []], ['trap -p', []],
  ['tool=curl; "$tool" x', ['curl']], ['tool="cu"rl; "$tool" x', ['curl']],
  ['tool=curl; echo x; "$tool" x', ['curl']], ['tool=curl; printf "%s" x; "$tool" x', ['curl']],
  ['tool=curl; tool=wget "$tool" x', ['curl']], ['tool=curl; (tool=wget); "$tool" x', ['curl']],
  ['tool=curl; out=$(tool=wget); "$tool" x', ['curl']],
  ['tool=curl; tool=wget & "$tool" x', ['curl']],
  ['f() { curl x; }; unset -f f; f', ['curl', 'f']],
  ['f() { curl x; }; unset -v f; f', ['curl']],
  ['[ -f file ] && curl x', ['curl']],
  ['time -p curl x', ['curl']], ["'time' -p curl x", ['curl', 'time']],
];

for (const [source, tools] of exact) test(`edge inventory: ${source}`, async () => {
  const result = await analyzeShell(source);
  assert.deepEqual(result.tools, tools);
  assert.deepEqual(result.issues, []);
});

const gaps: [string, string][] = [
  ['cu\\\nrl x', 'parse-error'],
  ['"$TOOL" x', 'dynamic-command'], ['$(cat tool.txt) x', 'dynamic-command'],
  ["$'cu\\x72l' x", 'dynamic-command'], ['${tools[0]} x', 'dynamic-command'],
  ['c* x', 'dynamic-command'], ['${!name} x', 'dynamic-command'],
  ['eval "$CODE"', 'dynamic-code'], ['source "$LIB"', 'external-script'],
  ['source ./missing.sh', 'external-script'], ['bash script.sh', 'external-script'],
  ['bash', 'external-script'], ['bash -c "$CODE"', 'dynamic-code'],
  ["bash <<'END'\ncurl x\nEND", 'external-script'],
  ["env -S 'curl x'", 'dynamic-code'], ['sudo -s curl x', 'dynamic-code'],
  ['env "$COMMAND" x', 'dynamic-command'], ['timeout "$SECONDS" curl x', 'dynamic-command'],
  ["xargs -I{} sh -c '{}'", 'dynamic-code'], ["find . -exec bash -c '{}' \\;", 'dynamic-code'],
  ['find . -exec {} x \\;', 'dynamic-command'], ['xargs -I{} {}', 'dynamic-command'],
  ["python3 -c 'import subprocess; subprocess.run([\"curl\"])'", 'opaque-execution'],
  ["node -e 'require(\"child_process\").execSync(\"curl x\")'", 'opaque-execution'],
  ["awk 'BEGIN { system(\"curl x\") }'", 'opaque-execution'], ['make build', 'opaque-execution'],
  ['npm run build', 'opaque-execution'], ['ssh host curl x', 'opaque-execution'],
  ["alias c='curl'; c x", 'shell-state'], ['enable -n echo; echo x', 'shell-state'],
  ['shopt -s expand_aliases', 'shell-state'], ['PATH=/other curl x', 'shell-state'],
  ['IFS=:; "$TOOL"', 'shell-state'], ['cd other; source ./lib.sh', 'shell-state'],
  ['coproc worker { curl x; }', 'parse-error'], ['if', 'parse-error'],
  ['curl x; if', 'parse-error'], ['/usr/bin/curl x', 'external-script'],
  ['tool=curl; read tool; "$tool" x', 'dynamic-command'],
  ['tool=curl; printf -v tool wget; "$tool" x', 'dynamic-command'],
  ['tool=curl; ((tool=1)); "$tool" x', 'dynamic-command'],
  ['tool=curl; echo $((tool=1)); "$tool" x', 'dynamic-command'],
  ['tool=curl; tool+=x; "$tool" x', 'dynamic-command'],
  ['if true; then tool=curl; fi; "$tool" x', 'dynamic-command'],
  ['for tool in curl wget; do "$tool" x; done', 'dynamic-command'],
  ['declare -n tool=other; tool=curl; "$tool" x', 'shell-state'],
  ['f() { curl x; }; source ./unknown; f', 'shell-state'],
  ['builtin curl x', 'shell-state'],
  ["mapfile -C 'curl x' lines", 'dynamic-code'],
  ["compgen -C 'curl x'", 'dynamic-code'],
];

for (const [source, code] of gaps) test(`explicit gap: ${source}`, async () => {
  const result = await analyzeShell(source);
  assert.ok(result.issues.some(issue => issue.code === code), JSON.stringify(result));
  assert.equal(result.complete, false);
});

test('source paths resolve from supplied cwd, not the directory of the calling script', async () => {
  const result = await analyzeShell('source ./lib.sh', { filename: '/scripts/main.sh', cwd: '/work', files: { '/work/lib.sh': 'curl x', '/scripts/lib.sh': 'wget x' } });
  assert.deepEqual(result.tools, ['curl']);
  assert.deepEqual(result.issues, []);
});

test('missing source invalidates known functions', async () => {
  const result = await analyzeShell('f() { curl x; }; source ./unknown; f');
  assert.notEqual(result.calls.at(-1)?.kind, 'function');
});

test('source cycle terminates and retains already found tools', async () => {
  const result = await analyzeShell('source ./lib.sh', { filename: 'main.sh', files: { 'lib.sh': 'curl x; source ./main.sh', 'main.sh': 'source ./lib.sh' } });
  assert.deepEqual(result.tools, ['curl']);
  assert.ok(result.issues.some(issue => issue.code === 'analysis-limit'));
});

test('nested script locations refer to their own source and link back to the caller', async () => {
  const result = await analyzeShell("echo ready\nbash -c 'curl x\njq .'", { filename: 'main.sh' });
  const jq = result.calls.find(call => call.name === 'jq')!;
  assert.equal(jq.location.line, 2);
  assert.equal(jq.via?.line, 2);
  assert.equal(jq.via?.file, 'main.sh');
});

test('does not guess path availability by taking its basename', async () => {
  const result = await analyzeShell('/opt/curl x', { availableCommands: ['curl'] });
  assert.deepEqual(result.missing, ['/opt/curl']);
});

test('availability excludes probes and keeps conditional missing calls', async () => {
  const result = await analyzeShell('command -v absent; false && absent; grep x file', { availableCommands: ['grep'] });
  assert.deepEqual(result.missing, ['absent']);
  assert.ok(result.calls.find(call => call.name === 'absent' && call.kind === 'tool')?.context.includes('list'));
});

test('parallel callers do not share mutable parser or analysis state', async () => {
  const results = await Promise.all(['a=curl; "$a" x', 'a=wget; "$a" x', '"$a" x'].map(source => analyzeShell(source)));
  assert.deepEqual(results.map(result => result.tools), [['curl'], ['wget'], []]);
  assert.equal(results[2].complete, false);
});

test('conditional working-directory changes prevent assumed source resolution', async () => {
  const result = await analyzeShell('if test -n "$X"; then cd subdir; fi; source ./lib.sh', { files: { 'lib.sh': 'curl x' } });
  assert.deepEqual(result.tools, []);
  assert.ok(result.issues.some(issue => issue.code === 'external-script'));
});

test('Bash test syntax is retained as a builtin requirement', async () => {
  const result = await analyzeShell('[ -f file ]');
  assert.deepEqual(result.builtins, ['[']);
});

test('shell children do not inherit unexported shell functions', async () => {
  const result = await analyzeShell("f() { curl x; }; bash -c 'f'");
  assert.deepEqual(result.tools, ['bash', 'curl', 'f']);
});
