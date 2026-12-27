import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { mkdirFusePath, symlinkFusePath, writeFuseFile } from 'safe-bash-contracts';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// GNU MO catalogue and Bash stdin results recorded with en_US.utf8.
const catalogue = Uint8Array.from(Buffer.from("3hIElQAAAAAGAAAAHAAAAEwAAAAAAAAAAAAAAAAAAAB8AAAACwAAAH0AAAAGAAAAiQAAAAYAAACQAAAABgAAAJcAAAAGAAAAngAAADgAAAClAAAACgAAAN4AAAASAAAA6QAAAAQAAAD8AAAAAwAAAAEBAAAKAAAABQEAAABIZWxsbyAkbmFtZQBlZmZlY3QAZXNjYXBlAHF1b3RlZABzaW1wbGUAQ29udGVudC1UeXBlOiB0ZXh0L3BsYWluOyBjaGFyc2V0PVVURi04Ckxhbmd1YWdlOiBlbl9VUwoASG9sYSAkbmFtZQAkKHByaW50ZiBleGVjdXRlZCkAYVxuYgBhImIAdHJhbnNsYXRlZAA=", 'base64'));
const cases = [
  {
    "source": "LANGUAGE=C\nmissing_durable_command\nprintf \"<%s>\" $\"simple\"",
    "stdout": "<translated>",
    "stderr": "missing_durable_command: command not found\n",
    "status": 0
  },
  {
    "source": "set -m\nLANGUAGE=C\nnoop\nprintf \"<%s>\" $\"simple\"",
    "stdout": "<simple>",
    "stderr": "",
    "status": 0
  },

  {
    "source": "shopt -s expand_aliases\nalias x='printf %s $\"simple\"'\nLC_ALL=C; printf \"<%s>\" \"$(x)\"",
    "stdout": "<simple>",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s expand_aliases\nalias x='printf %s $\"simple\"'\nprintf \"<%s>\" \"$(x)\"",
    "stdout": "<translated>",
    "stderr": "",
    "status": 0
  },
  {
    "source": "LC_ALL=C; printf \"<%s>\" \"`printf %s $\\\"simple\\\"`\"",
    "stdout": "<simple>",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s expand_aliases\nalias x='printf %s $\"simple\"'\nf(){ printf \"<%s>\" \"$(x)\"; }; LC_ALL=C; f",
    "stdout": "<simple>",
    "stderr": "",
    "status": 0
  },

  {
    "source": "LC_ALL=C; printf \"<%s>\" \"$(printf %s $\"simple\")\"",
    "stdout": "<translated>",
    "stderr": "",
    "status": 0
  },
  {
    "source": "TEXTDOMAIN=other; printf \"<%s>\" \"$(printf %s $\"simple\")\"",
    "stdout": "<translated>",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s noexpand_translation; name=world; printf \"<%s>\" \"$(printf %s $\"Hello $name\")\"",
    "stdout": "<Hola world>",
    "stderr": "",
    "status": 0
  },
  {
    "source": "f(){ printf \"<%s>\" \"$(printf %s $\"simple\")\"; }; LC_ALL=C; f",
    "stdout": "<translated>",
    "stderr": "",
    "status": 0
  },
  {
    "source": "printf \"<%s>\" \"${x:-$\"simple\"}\"",
    "stdout": "<translated>",
    "stderr": "",
    "status": 0
  },
  {
    "source": "printf \"<%s>\" $\\\n\"simple\"",
    "stdout": "<translated>",
    "stderr": "",
    "status": 0
  },
  {
    "source": "name=world; printf \"<%s>\" $\"Hello \\\\n$name\"",
    "stdout": "<Hello \\nworld>",
    "stderr": "",
    "status": 0
  },

  {
    "source": "LANGUAGE=C\nprintf \"<%s>\" $\"simple\"",
    "stdout": "<translated>",
    "stderr": "",
    "status": 0
  },
  {
    "source": "export LANGUAGE=C\nprintf \"<%s>\" $\"simple\"",
    "stdout": "<translated>",
    "stderr": "",
    "status": 0
  },
  {
    "source": "LANGUAGE=C\nnoop\nprintf \"<%s>\" $\"simple\"",
    "stdout": "<simple>",
    "stderr": "",
    "status": 0
  },
  {
    "source": "LANGUAGE=C\nvalue=$(printf %s x)\nprintf \"<%s>\" $\"simple\"",
    "stdout": "<simple>",
    "stderr": "",
    "status": 0
  },
  {
    "source": "LANGUAGE=C\n(:)\nprintf \"<%s>\" $\"simple\"",
    "stdout": "<translated>",
    "stderr": "",
    "status": 0
  },
  {
    "source": "LANGUAGE=C\nnoop\nLANGUAGE=en_US\nprintf \"<%s>\" $\"simple\"",
    "stdout": "<simple>",
    "stderr": "",
    "status": 0
  },
  {
    "source": "LANGUAGE=C noop\nprintf \"<%s>\" $\"simple\"",
    "stdout": "<translated>",
    "stderr": "",
    "status": 0
  },
  {
    "source": "unset LANGUAGE\nnoop\nprintf \"<%s>\" $\"simple\"",
    "stdout": "<translated>",
    "stderr": "",
    "status": 0
  },
  {
    "source": "(LANGUAGE=C; noop)\nprintf \"<%s>\" $\"simple\"",
    "stdout": "<translated>",
    "stderr": "",
    "status": 0
  },

  {
    "source": "read -r value <<$\"simple\"\nbody\ntranslated\nprintf \"<%s>\" \"$value\"",
    "stdout": "<body>",
    "stderr": "",
    "status": 0
  },
  {
    "source": "read -r value <<$\"effect\"\nbody\n$(printf executed)\nprintf \"<%s>\" \"$value\"",
    "stdout": "<body>",
    "stderr": "",
    "status": 0
  },
  {
    "source": "read -r value <<$\"quoted\"\nbody\nab\nprintf \"<%s>\" \"$value\"",
    "stdout": "<body>",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s noexpand_translation\nread -r value <<$\"quoted\"\nbody\na\"b\nprintf \"<%s>\" \"$value\"",
    "stdout": "<body>",
    "stderr": "",
    "status": 0
  },
  {
    "source": "printf \"%s\" $\"simple\" | { read -r value; printf \"<%s>\" \"$value\"; }",
    "stdout": "<translated>",
    "stderr": "",
    "status": 0
  },
  {
    "source": "printf \"%s\" $\"simple\" & wait",
    "stdout": "translated",
    "stderr": "",
    "status": 0
  },
  {
    "source": "for i in a b; do eval 'printf \"<%s>\" $\"simple\"'; TEXTDOMAIN=other; done",
    "stdout": "<translated><simple>",
    "stderr": "",
    "status": 0
  },

  {
    "source": "printf \"<%s>\" $\"simple\" $\"simple\"",
    "stdout": "<translated><translated>",
    "stderr": "",
    "status": 0
  },
  {
    "source": "for i in a b; do eval 'printf \"<%s>\" $\"simple\"'; done",
    "stdout": "<translated><translated>",
    "stderr": "",
    "status": 0
  },
  {
    "source": "f(){ printf \"<%s>\" $\"simple\"; }; LC_ALL=C; f",
    "stdout": "<translated>",
    "stderr": "",
    "status": 0
  },
  {
    "source": "f(){ printf \"<%s>\" $\"Hello $name\"; }; name=world; f",
    "stdout": "<Hola world>",
    "stderr": "",
    "status": 0
  },
  {
    "source": "f(){ printf \"<%s>\" $\"simple\"; }; declare -f f",
    "stdout": "f () \n{ \n    printf \"<%s>\" \"translated\"\n}\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "printf \"<%s>\" \"$(printf %s $\"simple\")\"",
    "stdout": "<translated>",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s noexpand_translation\nf(){ printf \"<%s>\" $\"Hello $name\"; }; name=world; f",
    "stdout": "<Hola $name>",
    "stderr": "",
    "status": 0
  },
  {
    "source": "printf \"<%s>\" $\"missing ${name:-default}\"",
    "stdout": "<missing default>",
    "stderr": "",
    "status": 0
  },
  {
    "source": "printf \"<%s>\" $\"x$(printf %s inner)y\"",
    "stdout": "<xinnery>",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s expand_aliases\nalias quoted='printf \"<%s>\" $\"simple\"'\nquoted",
    "stdout": "<translated>",
    "stderr": "",
    "status": 0
  },
  {
    "source": "printf \"<%s>\" $\"\"",
    "stdout": "<>",
    "stderr": "",
    "status": 0
  },

  {
    "source": "name=world; printf \"<%s>\" $\"Hello $name\"",
    "stdout": "<Hola world>",
    "stderr": "",
    "status": 0
  },
  {
    "source": "name=world; LC_ALL=C; printf \"<%s>\" $\"Hello $name\"",
    "stdout": "<Hola world>",
    "stderr": "",
    "status": 0
  },
  {
    "source": "name=world\nLC_ALL=C\nprintf \"<%s>\" $\"Hello $name\"",
    "stdout": "<Hello world>",
    "stderr": "",
    "status": 0
  },
  {
    "source": "LC_ALL=C printf \"<%s>\" $\"simple\"",
    "stdout": "<translated>",
    "stderr": "",
    "status": 0
  },
  {
    "source": "TEXTDOMAIN=other; printf \"<%s>\" $\"simple\"",
    "stdout": "<translated>",
    "stderr": "",
    "status": 0
  },
  {
    "source": "TEXTDOMAIN=other\nprintf \"<%s>\" $\"simple\"",
    "stdout": "<simple>",
    "stderr": "",
    "status": 0
  },
  {
    "source": "printf \"<%s>\" $\"effect\"",
    "stdout": "<executed>",
    "stderr": "",
    "status": 0
  },
  {
    "source": "printf \"<%s>\" $\"quoted\"",
    "stdout": "<ab>",
    "stderr": "",
    "status": 0
  },
  {
    "source": "printf \"<%s>\" $\"escape\"",
    "stdout": "<a\\nb>",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s noexpand_translation; name=world; printf \"<%s>\" $\"Hello $name\"",
    "stdout": "<Hola world>",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s noexpand_translation\nname=world; printf \"<%s>\" $\"Hello $name\"",
    "stdout": "<Hola $name>",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s noexpand_translation\nprintf \"<%s>\" $\"effect\"",
    "stdout": "<$(printf executed)>",
    "stderr": "",
    "status": 0
  }
];
for (const [index, fixture] of cases.entries()) for (const restore of [false, true]) for (const streamed of [false, true]) test(`locale quoting ${index}, restore=${restore}, streamed=${streamed}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand(), { name: 'noop', execute: () => ({ exitCode: 0 }) }]);
  try {
    await mkdirFusePath(fs, '/locale/en_US/LC_MESSAGES', { recursive: true });
    await writeFuseFile(fs, '/locale/en_US/LC_MESSAGES/durable.mo', catalogue);
    const source = streamed ? 'source /dev/stdin' : fixture.source;
    let execution = new DurableExecution(source, { fs, commands, ...(streamed ? { stdin: new TextEncoder().encode(fixture.source) } : {}), env: {
      LC_ALL: 'en_US.utf8', LANGUAGE: 'en_US', TEXTDOMAIN: 'durable', TEXTDOMAINDIR: '/locale',
    } });
    for (let count = 0; count < 1000 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.stdout);
    assert.equal(new TextDecoder().decode(execution.result.stderr), fixture.stderr);
    assert.equal(execution.result.exitCode, fixture.status);
  } finally { await fs.destroy(); }
});

for (const streamed of [false, true]) test(`completed translations survive catalogue replacement, streamed=${streamed}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand(), { name: 'noop', execute: () => ({ exitCode: 0 }) }]);
  const body = 'printf "<%s>" $"effect"', source = streamed ? 'source /dev/stdin' : body;
  let changed = false, translations = 0;
  try {
    await mkdirFusePath(fs, '/locale/en_US/LC_MESSAGES', { recursive: true });
    await writeFuseFile(fs, '/locale/en_US/LC_MESSAGES/durable.mo', catalogue);
    let execution = new DurableExecution(source, { fs, commands, ...(streamed ? { stdin: body } : {}), env: {
      LC_ALL: 'en_US.utf8', LANGUAGE: 'en_US', TEXTDOMAIN: 'durable', TEXTDOMAINDIR: '/locale',
    } });
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'after-translation') {
        translations++;
        await writeFuseFile(fs, '/locale/en_US/LC_MESSAGES/durable.mo', new Uint8Array());
        changed = true;
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.ok(changed); assert.equal(translations, 1);
    assert.equal(execution.executionState, 'finished');
    assert.equal(new TextDecoder().decode(execution.result.stdout), '<executed>');
    assert.equal(execution.result.stderr.length, 0); assert.equal(execution.result.exitCode, 0);
  } finally { await fs.destroy(); }
});

for (const body of [
  'read -r value <<$"simple"\nbody\ntranslated\nprintf "<%s>" "$value"\n',
  'f(){\nprintf "<%s>" $"simple"\n}\nf\n',
]) test(`locale source restores through byte-at-a-time pipe: ${JSON.stringify(body)}`, async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry([createPrintfCommand(), { name: 'produce', execute: async context => {
    await context.stdout.write(new TextEncoder().encode(body)); return { exitCode: 0 };
  } }]);
  const source = 'source <(produce)';
  try {
    await mkdirFusePath(fs, '/locale/en_US/LC_MESSAGES', { recursive: true });
    await writeFuseFile(fs, '/locale/en_US/LC_MESSAGES/durable.mo', catalogue);
    let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 1 }, env: {
      LC_ALL: 'en_US.utf8', LANGUAGE: 'en_US', TEXTDOMAIN: 'durable', TEXTDOMAINDIR: '/locale',
    } });
    for (let count = 0; count < 1500 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(new TextDecoder().decode(execution.result.stdout), body.startsWith('read') ? '<body>' : '<translated>');
    assert.equal(execution.result.stderr.length, 0); assert.equal(execution.result.exitCode, 0);
  } finally { await fs.destroy(); }
});

test('catalogue input budget is enforced before any command', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand(), { name: 'noop', execute: () => ({ exitCode: 0 }) }]);
  try {
    await mkdirFusePath(fs, '/locale/en_US/LC_MESSAGES', { recursive: true });
    await writeFuseFile(fs, '/locale/en_US/LC_MESSAGES/durable.mo', catalogue);
    const execution = new DurableExecution('printf bad; printf %s $"simple"', { fs, commands, limits: { maxReadBytes: catalogue.length - 1 }, env: {
      LC_ALL: 'en_US.utf8', LANGUAGE: 'en_US', TEXTDOMAIN: 'durable', TEXTDOMAINDIR: '/locale',
    } });
    assert.equal((await execution.step()).kind, 'before-translation');
    await assert.rejects(execution.run(), /Translation input byte limit exceeded/);
    assert.equal(execution.result.stdout.length, 0);
  } finally { await fs.destroy(); }
});

for (const mutation of ['cursor', 'receipt', 'origin']) test(`reject invalid translation ${mutation}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand(), { name: 'noop', execute: () => ({ exitCode: 0 }) }]);
  const source = 'printf %s $"simple"';
  try {
    const execution = new DurableExecution(source, { fs, commands });
    await execution.step();
    if (mutation !== 'cursor') await execution.step();
    const snapshot = JSON.parse(execution.snapshot());
    if (mutation === 'cursor') snapshot.frames[0].translating = 9;
    else if (mutation === 'receipt') snapshot.sources[0].translation.values[0].message = 'different';
    else snapshot.sources[0].translatedFrom = snapshot.sources[0].script;
    assert.throws(() => DurableExecution.restore(source, JSON.stringify(snapshot), { fs, commands }), /Invalid durable shell snapshot/);
  } finally { await fs.destroy(); }
});

for (const raw of [false, true]) test(`catalogue path retains filesystem identity, raw=${raw}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  const source = raw ? 'TEXTDOMAINDIR=$\'/\\xff\'\nprintf %s $"simple"' : 'printf %s $"simple"';
  let lookups = 0;
  try {
    await mkdirFusePath(fs, '/target/locale/en_US/LC_MESSAGES', { recursive: true });
    await mkdirFusePath(fs, '/target/child');
    await mkdirFusePath(fs, '/work');
    await symlinkFusePath(fs, '/target/child', '/work/link');
    await mkdirFusePath(fs, '/raw/en_US/LC_MESSAGES', { recursive: true });
    await writeFuseFile(fs, raw ? '/raw/en_US/LC_MESSAGES/durable.mo' : '/target/locale/en_US/LC_MESSAGES/durable.mo', catalogue);
    if (raw) {
      const lookup = fs.lookup.bind(fs);
      fs.lookup = (parent, name, options) => {
        if (name.length === 1 && name[0] === 255) { lookups++; return lookup(parent, new TextEncoder().encode('raw'), options); }
        return lookup(parent, name, options);
      };
    }
    let execution = new DurableExecution(source, { fs, commands, cwd: '/work', env: {
      LC_ALL: 'en_US.utf8', LANGUAGE: 'en_US', TEXTDOMAIN: 'durable', TEXTDOMAINDIR: 'link/../locale',
    } });
    for (let count = 0; count < 100 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (raw && event.kind === 'before-translation') assert.ok(Array.isArray(event.path));
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'translated');
    assert.equal(execution.result.stderr.length, 0); assert.equal(execution.result.exitCode, 0);
    if (raw) assert.ok(lookups > 0);
  } finally { await fs.destroy(); }
});

test('translation boundary signals do not change the selected input-unit domain', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  const source = 'trap \'TEXTDOMAIN=other\' USR1\nprintf %s $"simple"';
  let sent = false;
  try {
    await mkdirFusePath(fs, '/locale/en_US/LC_MESSAGES', { recursive: true });
    await writeFuseFile(fs, '/locale/en_US/LC_MESSAGES/durable.mo', catalogue);
    let execution = new DurableExecution(source, { fs, commands, env: {
      LC_ALL: 'en_US.utf8', LANGUAGE: 'en_US', TEXTDOMAIN: 'durable', TEXTDOMAINDIR: '/locale',
    } });
    for (let count = 0; count < 150 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!sent && event.kind === 'before-translation') { sent = true; execution.deliverSignal('USR1'); }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.ok(sent); assert.equal(execution.executionState, 'finished');
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'translated');
    assert.equal(execution.result.stderr.length, 0); assert.equal(execution.result.exitCode, 0);
  } finally { await fs.destroy(); }
});
