import { expect, test } from 'vitest';
import { Volume } from 'memfs';
import { zipSync, unzipSync, strToU8 } from 'fflate';
import { execute, run, defaultLimits, type InvocationContext } from './engine.js';
import { OwnedArguments } from './argv.js';
import { utf8Codec } from './codecs/utf8.js';
import reference from './workbook-errors-reference.json' with { type: 'json' };

async function invoke(bytes: Uint8Array, format: string, sdk = true, overrides: Partial<InvocationContext> = {}) {
  const volume = new Volume(); volume.mkdirSync('/work');
  let stdout = '', stderr = '';
  const context: InvocationContext = {
    cwd: '/work',
    fs: {
      readFile: async path => Uint8Array.from(volume.readFileSync(path) as Buffer),
      writeFile: async (path, data) => { volume.writeFileSync(path, data); }
    },
    stdin: (async function* () { yield bytes; })(), stdinIsDefault: false,
    stdout: { write: async bytes => { stdout += new TextDecoder().decode(bytes); } },
    stderr: { write: async bytes => { stderr += new TextDecoder().decode(bytes); } },
    terminal: { stdinIsTTY: false, stdoutIsTTY: false, stderrIsTTY: false, columns: 80, lines: 24 },
    env: {}, codecs: [utf8Codec], compression: [], databases: [],
    locale: { profile: 'C', timezone: 'UTC', formatNumber: String },
    clock: { now: () => 0 }, limits: defaultLimits, signal: new AbortController().signal,
    registerCleanup() {}, ...overrides
  };
  const status = sdk
    ? await run({ command: 'in2csv', settings: { filetype: format as 'xls' | 'xlsx', write_sheets: '-', input_path: '-' } }, context)
    : await execute('in2csv', { ...context, argv: new OwnedArguments(
      ['-f', format, '--write-sheets', '-', '-'].map(value => strToU8(value)), context.limits) });
  return { stdout, stderr, status, files: volume.toJSON() };
}

for (const item of reference.cases) test(`workbook diagnostics: ${item.name}`, async () => {
  expect(await invoke(Buffer.from(item.input, 'base64'), item.format)).toEqual({
    stdout: item.stdout, stderr: item.stderr, status: item.status,
    files: item.status === 0 ? { '/work/stdin_0.csv': item.stdout } : { '/work': null }
  });
});

test('argv preserves the workbook error and does not create side exports', async () => {
  const item = reference.cases.find(item => item.name === 'content types CRC mismatch')!;
  expect(await invoke(Buffer.from(item.input, 'base64'), item.format, false)).toEqual({
    stdout: item.stdout, stderr: item.stderr, status: item.status, files: { '/work': null }
  });
});

const valid = Buffer.from(reference.cases[0]!.input, 'base64');

test.each([
  ['archive members', { maxArchiveMembers: 1 }],
  ['inflated bytes', { maxInflatedBytes: 1 }],
  ['retained bytes', { maxRetainedBytes: 4096 }],
  ['work', { maxWork: 16 }]
] as const)('workbook %s limits remain sandbox refusals', async (name, limits) => {
  const result = await invoke(valid, 'xlsx', true, { limits: { ...defaultLimits, ...limits } });
  expect(result).toMatchObject({ stdout: '', status: 78, files: { '/work': null } });
  if (name === 'work') expect(result.stderr).toBe(''); // An exhausted work budget also bounds diagnostic output.
  else expect(result.stderr).toContain('csvkit: unsupported or unqualified:');
});

test.each([
  ['unqualified XML syntax', { 'xl/worksheets/sheet1.xml': strToU8('<') }],
  ['DTD', { '[Content_Types].xml': strToU8('<!DOCTYPE Types><Types/>') }],
  ['unsafe path', { '../outside.xml': strToU8('<outside/>') }]
])('workbook %s remains a sandbox refusal', async (_, additions) => {
  const result = await invoke(zipSync({ ...unzipSync(valid), ...additions }), 'xlsx');
  expect(result).toMatchObject({ stdout: '', status: 78, files: { '/work': null } });
  expect(result.stderr).toContain('csvkit: unsupported or unqualified:');
});

test('workbook cancellation retains the caller reason', async () => {
  const controller = new AbortController();
  const reason = new SyntaxError('caller cancellation'); controller.abort(reason);
  await expect(invoke(valid, 'xlsx', true, { signal: controller.signal })).rejects.toBe(reason);
});
