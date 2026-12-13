import assert from 'node:assert/strict';
import {test} from 'node:test';
import {memory, observe} from './native-memory.mjs';
import {mkdirFusePath, writeFuseFile, removeFusePath, symlinkFusePath} from "@poe-platform/safe-fs/runtime-core";
import {discoverSkillsAsync as reference} from '@poe-code/agent-skill-config/node';
import {discoverSkillsAsync as own} from '../dist/index.js';

test('async discovery is owned by the native package', () => {
  assert.notEqual(own, reference);
});

test('native discovery includes system skills without host-side root expansion', async () => {
  const fs = await memory();
  for (const name of ['user', '.system/builtin']) {
    await mkdirFusePath(fs, `/skills/${name}`, {recursive: true});
    await writeFuseFile(fs, `/skills/${name}/SKILL.md`, new TextEncoder().encode(name));
  }
  const options = {fs, cwd: '/', homeDir: '/'};
  assert.deepEqual((await own(['/skills'], options)).map(skill => skill.name), ['user', 'builtin']);
  assert.deepEqual(await own(['/skills', '/skills/.system'], options), await reference(['/skills', '/skills/.system'], options));
});

async function fixture(settings = {}) {
  const backing = await memory({
    '/work/skills/z/SKILL.md': 'last',
    '/work/skills/a/SKILL.md': '\uFEFFfirst',
    '/work/skills/empty/other': 'skip',
    '/work/skills/file': 'skip',
    '/work/other/a/SKILL.md': 'another',
    '/work/skills/\u{10000}/SKILL.md': 'astral',
    '/work/skills/\uE000/SKILL.md': 'bmp'
  });
  await settings.setup?.(backing);
  const {fs, events, controller} = observe(backing, {
    async before(method, args, _backing, controller, path) {
      const override = await settings.call?.(method, [path, ...args], controller);
      if (override !== undefined) return override;
      if (method === 'readdir' && settings.entries) {
        const page = await backing.readdir(...args);
        return {...page, entries: page.entries.map((entry, index) => ({...page.entries[page.entries.length - index - 1], nextOffset: entry.nextOffset}))};
      }
    }
  });
  const options = {fs, cwd: '/work', homeDir: '/home', signal: controller.signal};
  return {options, events, controller};
}

async function compare(directories, settings) {
  const a = await fixture(settings), b = await fixture(settings);
  const outcome = async (fn, f) => {
    try { return {value: await fn(directories, f.options)}; }
    catch (error) { return {error: {name: error?.name, message: error?.message, code: error?.code}}; }
  };
  assert.deepEqual(await outcome(own, a), await outcome(reference, b));
  assert.deepEqual(a.events, b.events);
}

test('async discovery retains UTF-16 order, duplicate paths, decoding and filesystem traces', async () => {
  for (const entries of [false, true]) {
    await compare(['missing', 'skills', 'skills/../skills', 'other'], {entries});
  }
  await compare(['skills'], {call(method, [path, , , offset, size]) {
    if (method === 'read' && path.endsWith('/a/SKILL.md')) return new TextEncoder().encode('\uFEFFsupplied bytes').slice(Number(offset), Number(offset) + size);
  }});
});

test('async discovery rejects symlink roots and nonregular skill files at the reference stage', async () => {
  await compare(['alias'], {async setup(fs) {await symlinkFusePath(fs, '/work/skills', '/work/alias');}});
  await compare(['skills'], {async setup(fs) {
    await removeFusePath(fs, '/work/skills/a/SKILL.md');
    await symlinkFusePath(fs, '/work/skills/z/SKILL.md', '/work/skills/a/SKILL.md');
  }});
  await compare(['skills'], {async setup(fs) {
    await removeFusePath(fs, '/work/skills/a/SKILL.md');
    await mkdirFusePath(fs, '/work/skills/a/SKILL.md');
  }});
  await compare(['skills'], {async setup(fs) {await symlinkFusePath(fs, '/work/other/a', '/work/skills/link');}});
});

test('async discovery only recovers own ENOENT errors in the admitted operations', async () => {
  for (const [method, path] of [
    ['lookup', '/work/skills'], ['readdir', '/work/skills'],
    ['lookup', '/work/skills/a'], ['lookup', '/work/skills/a/SKILL.md'],
    ['read', '/work/skills/a/SKILL.md']
  ]) for (const code of ['ENOENT', 'ENOTDIR', 'EACCES']) {
    const error = Object.assign(new Error('injected'), {code});
    await compare(['skills', 'other'], {call(op, [target]) {if (op === method && target === path) throw error;}});
  }
  for (const error of [Object.assign(new Error('foreign'), {code: 'EACCES'}),
    {code: 'ENOENT'}, Object.assign(Object.create(Object.assign(new Error('inherited'), {code: 'ENOENT'})), {})]) {
    for (const fn of [own, reference]) {
      const f = await fixture({call(method) {if (method === 'read') throw error;}});
      await assert.rejects(fn(['skills'], f.options), actual => actual === error);
    }
  }
});

test('async discovery preserves cancellation boundaries and closes the directory iterator', async () => {
  for (const stage of ['lookup', 'readdir', 'read']) {
    const reason = new Error('cancelled');
    await compare(['skills'], {call(method, args, controller) {if (method === stage) controller.abort(reason);}});
  }
  for (const fn of [own, reference]) {
    const f = await fixture(), reason = new Error('early');
    f.controller.abort(reason);
    let closed = false;
    function* directories() {try {yield 'skills';} finally {closed = true;}}
    await assert.rejects(fn(directories(), f.options), error => error === reason);
    assert.equal(closed, true);
    assert.deepEqual(f.events, []);
  }
});

test('async discovery uses the injected portable filesystem capability', async () => {
  const fs = await memory();
  await mkdirFusePath(fs, '/work/skills/demo', {recursive: true});
  await writeFuseFile(fs, '/work/skills/demo/SKILL.md', new TextEncoder().encode('\uFEFF# Demo'));
  const options = {fs, cwd: '/work', homeDir: '/home'};
  assert.deepEqual(await own(['missing', 'skills', 'skills'], options), await reference(['missing', 'skills', 'skills'], options));
  assert.deepEqual(await own(['skills'], options), [{name: 'demo', file: '/work/skills/demo/SKILL.md', content: '# Demo'}]);
});
