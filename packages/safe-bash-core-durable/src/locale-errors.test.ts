import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { mkdirFusePath, writeFuseFile } from 'safe-bash-contracts';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';
const catalogue = Uint8Array.from(Buffer.from("3hIElQAAAAAKAAAAHAAAAGwAAAAAAAAAAAAAAAAAAAC8AAAACwAAAL0AAAADAAAAyQAAAAYAAADNAAAABgAAANQAAAAGAAAA2wAAAAUAAADiAAAABgAAAOgAAAAEAAAA7wAAAAYAAAD0AAAAOAAAAPsAAAAKAAAANAEAAAYAAAA/AQAACAAAAEYBAAASAAAATwEAAAQAAABiAQAAHAAAAGcBAAADAAAAhAEAABcAAACIAQAACgAAAKABAAAASGVsbG8gJG5hbWUAYmFkAGJyb2tlbgBlZmZlY3QAZXNjYXBlAHByaW9yAHF1b3RlZABzZW1pAHNpbXBsZQBDb250ZW50LVR5cGU6IHRleHQvcGxhaW47IGNoYXJzZXQ9VVRGLTgKTGFuZ3VhZ2U6IGVuX1VTCgBIb2xhICRuYW1lACR7eEBafQAkKHByaW50ZgAkKHByaW50ZiBleGVjdXRlZCkAYVxuYgAkKHByaW50ZiBlZmZlY3QgPiYyKSQocHJpbnRmAGEiYgB4IjsgcHJpbnRmIGluamVjdGVkOyAieQB0cmFuc2xhdGVkAA==", 'base64'));
// Recorded Bash stdout/status and error presence; the core owns its diagnostics.
const cases = [
  {
    "source": "printf before; printf \"<%s>\" $\"broken\"; printf after",
    "stdout": "before",
    "stderr": "/bin/bash: command substitution: line 2: unexpected EOF while looking for matching `\"'\n",
    "status": 1
  },
  {
    "source": "printf before; printf \"<%s>\" $\"prior\"; printf after",
    "stdout": "before",
    "stderr": "/bin/bash: command substitution: line 2: unexpected EOF while looking for matching `\"'\n",
    "status": 1
  },
  {
    "source": "shopt -s noexpand_translation\nprintf %s $\"broken\"",
    "stdout": "$(printf",
    "stderr": "",
    "status": 0
  },
  {
    "source": "printf \"[%s]\" \"$(printf before; printf %s $\"broken\"; printf after)\"",
    "stdout": "",
    "stderr": "/bin/bash: command substitution: line 3: unexpected EOF while looking for matching `)'\n",
    "status": 1
  },
  {
    "source": "trap 'printf exit' EXIT; printf before; printf %s $\"broken\"",
    "stdout": "beforeexit",
    "stderr": "/bin/bash: command substitution: line 2: unexpected EOF while looking for matching `\"'\n",
    "status": 1
  },
  {
    "source": "printf before; printf hi > $\"broken\"; printf after",
    "stdout": "before",
    "stderr": "/bin/bash: command substitution: line 2: unexpected EOF while looking for matching `\"'\n",
    "status": 1
  },
  {
    "source": "printf before; x=$\"broken\"; printf after",
    "stdout": "before",
    "stderr": "/bin/bash: command substitution: line 2: unexpected EOF while looking for matching `\"'\n",
    "status": 1
  },
  {
    "source": "printf before; a=($\"broken\"); printf after",
    "stdout": "before",
    "stderr": "/bin/bash: array assign: line 1: unexpected EOF while looking for matching `\"'\n",
    "status": 1
  },
  {
    "source": "f(){ printf %s $\"broken\"; }; printf before; f; printf after",
    "stdout": "before",
    "stderr": "main: command substitution: line 2: unexpected EOF while looking for matching `\"'\n",
    "status": 1
  },
  {
    "source": "printf before; printf hi >&$\"broken\"-; printf after",
    "stdout": "before",
    "stderr": "/bin/bash: command substitution: line 2: unexpected EOF while looking for matching `\"'\n",
    "status": 1
  },
  {
    "source": "f(){ printf \"%s\" \"$(printf untouched)\"$\"broken\"; }; declare -f f",
    "stdout": "f () \n{ \n    printf \"%s\" \"$(printf untouched)\"\"$(printf\"\n}\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "printf before; printf \"<%s>\" $\"bad\"; printf after",
    "stdout": "before<>after",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=abc; printf before; printf \"<%s>\" $\"bad\"; printf after",
    "stdout": "before",
    "stderr": "${x@Z}: bad substitution\n",
    "status": 127
  },
  {
    "source": "set -u; printf before; printf \"<%s>\" $\"bad\"; printf after",
    "stdout": "before",
    "stderr": "x: unbound variable\n",
    "status": 127
  }
];
for (const [index, fixture] of cases.entries()) for (const restore of [false, true]) test(`translated substitution failure ${index}, restore=${restore}`, async () => {
 const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
 try {
  await mkdirFusePath(fs, '/locale/en_US/LC_MESSAGES', { recursive: true });
  await writeFuseFile(fs, '/locale/en_US/LC_MESSAGES/durable.mo', catalogue);
  let execution = new DurableExecution(fixture.source, { fs, commands, env: { LC_ALL:'en_US.utf8', LANGUAGE:'en_US', TEXTDOMAIN:'durable', TEXTDOMAINDIR:'/locale' } });
  for (let count=0; count<500 && execution.executionState !== 'finished'; count++) {
   await execution.step();
   if (restore) execution=DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, invocations:execution.invocations, files:execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
  }
  assert.equal(execution.executionState,'finished');
  assert.equal(new TextDecoder().decode(execution.result.stdout),fixture.stdout);
  assert.equal(execution.result.exitCode,fixture.status);
  const stderr=new TextDecoder().decode(execution.result.stderr);
  if (fixture.stderr && !fixture.stderr.includes("command substitution:") && !fixture.stderr.includes("array assign:")) assert.equal(stderr, fixture.stderr);
  else if (fixture.stderr) {
   assert.match(stderr,/command substitution:/);
   assert.equal(stderr.startsWith('effect'),fixture.stderr.startsWith('effect'));
   assert.equal(stderr.split('command substitution:').length,2);
  } else assert.equal(stderr,'');
 } finally { await fs.destroy(); }
});
