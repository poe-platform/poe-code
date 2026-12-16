import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gnuInformationSync } from './gnu-information.js';
import { createProcessSignalChannel, type ProcessSignalEvent } from 'safe-bash-contracts/process';
import { EnvProcessSignals, EnvSignalError, parseEnvOptions } from './commands/env-split.js';

// GNU coreutils env 9.7: optional signal lists use '=', and option order matters.
test('env accepts signal options around split strings without consuming the command', async () => {
  const parsed = await parseEnvOptions([
    '--ignore-signal=PIPE,TERM', '-S', '--block-signal=TERM --default-signal=PIPE',
    '--list-signal-handling', 'probe', '--ignore-signal=INT',
  ], {}, new AbortController().signal);
  assert.deepEqual(parsed.operands, ['probe', '--ignore-signal=INT']);
  assert.equal(parsed.flags.has('list-signal-handling'), true);
});

test('env signal options leave ordinary environment and literal operands intact', async () => {
  const parsed = await parseEnvOptions(['-i', '-u', 'OLD', '--default-signal', 'NEW=value', 'probe'], {}, new AbortController().signal);
  assert.deepEqual(parsed.operands, ['NEW=value', 'probe']);
  assert.deepEqual(parsed.values.get('u'), ['OLD']);
  assert.equal(parsed.flags.has('i'), true);
});

// Recorded GNU 9.4/Linux output, also specified by GNU 9.7 src/env.c.
test('env reports the final ordered signal dispositions in numeric order', async () => {
  const cases: [string[], string][] = [
    [['--ignore-signal=PIPE', '--block-signal=TERM'], 'PIPE       (13): IGNORE\nTERM       (15): BLOCK\n'],
    [['--ignore-signal=15', '--block-signal=SIGTERM'], 'TERM       (15): BLOCK,IGNORE\n'],
    [['--ignore-signal=PIPE,TERM', '--block-signal=TERM', '--default-signal=TERM'], 'PIPE       (13): IGNORE\n'],
    [['--block-signal=TERM', '--default-signal=TERM', '--ignore-signal=term'], 'TERM       (15): IGNORE\n'],
    [['--ignore-signal=,SIGIOT,,CLD,POLL,RTMIN+1,RTMAX-1,'], 'ABRT       ( 6): IGNORE\nCHLD       (17): IGNORE\nIO         (29): IGNORE\nRTMIN+1    (35): IGNORE\nRTMAX-1    (63): IGNORE\n'],
    [['--ignore-signal=', '--block-signal=KILL,STOP'], ''],
    [['--ignore-signal', '--block-signal', '--default-signal'], ''],
  ];
  for (const [args, expected] of cases) {
    const parsed = await parseEnvOptions(args, {}, new AbortController().signal);
    assert.equal(new EnvProcessSignals(parsed.signalOptions).report(), expected, args.join(' '));
  }
});

test('env validates signal lists and rejects explicit unchangeable dispositions at execution', async () => {
  for (const name of ['0', 'EXIT', '32', '33', '65', 'BOGUS', 'TERM INT', 'RTMIN+31', 'RTMAX-31']) {
    await assert.rejects(parseEnvOptions([`--ignore-signal=${name}`], {}, new AbortController().signal), EnvSignalError);
  }
  for (const option of ['--ignore-signal=KILL', '--default-signal=STOP']) {
    const parsed = await parseEnvOptions([option], {}, new AbortController().signal);
    assert.throws(() => new EnvProcessSignals(parsed.signalOptions), /failed to set signal action/);
  }
  await assert.rejects(parseEnvOptions(['--list-signal-handling=yes'], {}, new AbortController().signal), /does not take an argument/);
});

test('env filters explicit signals and nested defaults restore delivery without changing the parent', async () => {
  const source = createProcessSignalChannel();
  const parsed = await parseEnvOptions(['--ignore-signal=PIPE', '--block-signal=TERM'], {}, new AbortController().signal);
  const parent = new EnvProcessSignals(parsed.signalOptions, source);
  const seen: number[] = [];
  const accept = async (event: ProcessSignalEvent) => { seen.push(event.number); return { sequence: event.sequence }; };
  const stop = parent.subscribe(accept);
  for (const [number, name] of [[13, 'PIPE'], [15, 'TERM'], [2, 'INT']] as const) {
    await source.send({ number, name, target: 'process-group' });
  }
  assert.deepEqual(seen, [2]);
  await stop();
  const reset = await parseEnvOptions(['--default-signal=TERM'], {}, new AbortController().signal);
  const child = new EnvProcessSignals(reset.signalOptions, parent);
  assert.equal(child.report(), 'PIPE       (13): IGNORE\n');
  assert.equal(parent.report(), 'PIPE       (13): IGNORE\nTERM       (15): BLOCK\n');
  const stopChild = child.subscribe(accept);
  await source.send({ number: 15, name: 'TERM', target: 'process-group' });
  assert.deepEqual(seen, [2, 15]);
  await stopChild();
  await assert.rejects(source.send({ number: 15, name: 'TERM', target: 'process-group' }), /No process signal subscriber/);
});

test('env ignore/block all preserves KILL and STOP and cannot suppress cancellation', async () => {
  const source = createProcessSignalChannel();
  const controller = new AbortController();
  const parsed = await parseEnvOptions(['--ignore-signal', '--block-signal'], {}, controller.signal);
  const policy = new EnvProcessSignals(parsed.signalOptions, source);
  const seen: number[] = [];
  const stop = policy.subscribe(async event => { seen.push(event.number); return { sequence: event.sequence }; });
  for (const [number, name] of [[15, 'TERM'], [9, 'KILL'], [19, 'STOP']] as const) await source.send({ number, name, target: 'process-group' });
  assert.deepEqual(seen, [9, 19]);
  await stop();
  const reason = new Error('cancelled by owner');
  controller.abort(reason);
  await assert.rejects(parseEnvOptions(['--ignore-signal'], {}, controller.signal), error => error === reason);
});

test('env help documents its signal options', () => {
  const help = gnuInformationSync('env', ['--help'])!;
  for (const option of ['--default-signal[=SIG]', '--ignore-signal[=SIG]', '--block-signal[=SIG]', '--list-signal-handling']) assert.ok(help.includes(option), option);
});
