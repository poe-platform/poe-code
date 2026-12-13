import assert from 'node:assert/strict';
import {test} from 'node:test';
import {memory, observe} from './native-memory.mjs';
import {mkdirFusePath, writeFuseFile} from "@poe-platform/safe-fs/runtime-core";
import {resolveSkillReferenceAsync as reference} from '@poe-code/agent-skill-config/node';
import {resolveSkillReferenceAsync as own} from '../dist/index.js';

test('async reference resolution belongs to the native package', () => {
  assert.notEqual(own, reference);
});

async function fixture(paths = [], settings = {}) {
  const backing = await memory();
  for (const path of paths) await mkdirFusePath(backing, path, {recursive: true});
  if (settings.file) await writeFuseFile(backing, settings.file, new Uint8Array());
  const {fs, events, controller} = observe(backing, {
    before: (name, args, _backing, controller) => settings.call?.(name, args, controller)
  });
  return {events, controller, options: {fs, cwd: '/work', homeDir: '/home', signal: controller.signal}};
}

async function compare(ref, paths = [], settings = {}) {
  const a = await fixture(paths, settings), b = await fixture(paths, settings);
  const outcome = async (fn, f) => {
    try {return {value: await fn(ref, f.options)};}
    catch (error) {return {error: {name: error?.name, message: error?.message, code: error?.code}};}
  };
  assert.deepEqual(await outcome(own, a), await outcome(reference, b), ref);
  assert.deepEqual(a.events, b.events, ref);
}

test('async resolution preserves malformed admission, aliases and ordered search traces', async () => {
  for (const ref of ['', '.', '..', ' skill', 'skill ', 'a/b/c', 'a/', '/b', 'a\n',
    'claude/..', 'unknown/demo', 'poe-agent/demo', 'constructor/demo', 'demo',
    'CLAUDE/demo', 'claude-code/demo', 'codex/demo', 'cursor/demo', 'gemini/demo',
    'opencode/demo', 'goose/demo', 'demo\\name', '\uD800']) await compare(ref);
  for (const [agent, local, global] of [
    ['claude', '.claude/skills', '.claude/skills'],
    ['codex', '.codex/skills', '.codex/skills'],
    ['cursor', '.cursor/skills', '.cursor/skills-cursor'],
    ['gemini-cli', '.gemini/skills', '.gemini/skills'],
    ['opencode', '.opencode/skills', '.config/opencode/skills'],
    ['goose', '.agents/skills', '.agents/skills']
  ]) for (const paths of [
    [`/home/${global}/demo`], [`/work/${local}/demo`, `/home/${global}/demo`]
  ]) await compare(`${agent}/demo`, paths);
  await compare('demo', ['/work/.poe-code/skills', '/home/.poe-code/skills/demo'], {file: '/work/.poe-code/skills/demo'});
});

test('async resolution preserves provider failures and cancellation boundaries', async () => {
  for (const code of ['ENOENT', 'ENOTDIR', 'EACCES']) {
    await compare('demo', [], {call(name) {if (name === 'lookup') throw Object.assign(new Error('injected'), {code});}});
  }
  for (const failed of [false, true]) {
    const reason = new Error('cancelled');
    await compare('demo', ['/work/.poe-code/skills/demo'], {call(name, args, controller) {
      if (name === 'lookup') {controller.abort(reason); if (failed) throw new Error('host failure');}
    }});
  }
  for (const fn of [own, reference]) {
    const f = await fixture(), reason = new Error('already cancelled');
    f.controller.abort(reason);
    await assert.rejects(fn('', f.options), error => error === reason);
    assert.deepEqual(f.events, []);
    const noFs = {get fs() {throw new Error('must not inspect filesystem');}, cwd: '/work', homeDir: '/home'};
    assert.deepEqual(await fn('bad/name/extra', noFs), {kind: 'malformed', ref: 'bad/name/extra'});
  }
});
