import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem, mkdirFusePath } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createPythonCommands } from './index.js';

// Recorded POSIX results: every combination preserves both names, shared writes,
// and the surviving name after unlink. Missing sources raise FileNotFoundError.
// Run the bundled guest against memory files; CI needs no native Python process.
for (const dirfds of [true, false]) {
  for (const absoluteSource of [true, false]) {
    for (const absoluteDestination of [true, false]) {
      test(`Python linkat: source absolute=${absoluteSource}, destination absolute=${absoluteDestination}, dirfds=${dirfds}`, async () => {
        const fs = createMemoryFuseFileSystem();
        const cleanups: (() => void | Promise<void>)[] = [];
        let stdout = '', stderr = '';
        try {
          await mkdirFusePath(fs, '/work');
          const source = `import os
os.mkdir('d1')
os.mkdir('d2')
f = os.open('d1', os.O_RDONLY)
g = os.open('d2', os.O_RDONLY)
explicit = ${dirfds ? 'True' : 'False'}
kwargs = dict(src_dir_fd=f, dst_dir_fd=g) if explicit else {}
def operand(directory, name, absolute):
 path = directory + '/' + name
 return os.path.abspath(path) if absolute else name if explicit else path
def link(a, b):
 os.link(operand('d1', a, ${absoluteSource ? 'True' : 'False'}),
         operand('d2', b, ${absoluteDestination ? 'True' : 'False'}), **kwargs)
try:
 for a, b in [('a', 'b'), ('short', 'destination-' + 'x' * 200), ('source-' + 'x' * 200, 'tiny')]:
  original = b'hello\\x00\\xff'
  with open('d1/' + a, 'wb') as out: out.write(original)
  link(a, b)
  assert open('d1/' + a, 'rb').read() == original
  assert open('d2/' + b, 'rb').read() == original
  assert os.stat('d1/' + a).st_nlink == 2
  with open('d2/' + b, 'r+b') as out: out.write(b'HELLO')
  assert open('d1/' + a, 'rb').read() == b'HELLO\\x00\\xff'
  with open('d1/' + a, 'ab') as out: out.write(b'!')
  assert open('d2/' + b, 'rb').read() == b'HELLO\\x00\\xff!'
  os.unlink('d1/' + a)
  assert not os.path.exists('d1/' + a)
  assert open('d2/' + b, 'rb').read() == b'HELLO\\x00\\xff!'
  assert os.stat('d2/' + b).st_nlink == 1
  os.unlink('d2/' + b)
  try: link(a, b)
  except FileNotFoundError: pass
  else: raise AssertionError('missing source linked')
  assert not os.path.exists('d2/' + b)
 # An existing destination must not conceal a missing source through aliasing.
 with open('d2/existing', 'wb') as out: out.write(b'untouched')
 try: link('missing', 'existing')
 except FileNotFoundError: pass
 else: raise AssertionError('missing source linked to existing destination')
 assert open('d2/existing', 'rb').read() == b'untouched'
 assert os.stat('d2/existing').st_nlink == 1
 print('3 links, shared writes, unlink, missing sources: ok')
finally:
 os.close(f)
 os.close(g)
`;
          const result = await createPythonCommands()[1]!.execute({
            command: 'python3', args: ['-c', source], cwd: '/work', env: {}, fs,
            signal: new AbortController().signal, stdin: toByteSource(''), stdinIsDefault: true,
            registerCleanup: cleanup => { cleanups.push(cleanup); },
            stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
            stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
          });
          assert.deepEqual({ ...result, stdout, stderr }, {
            exitCode: 0, stdout: '3 links, shared writes, unlink, missing sources: ok\n', stderr: '',
          });
        } finally {
          for (const cleanup of cleanups) await cleanup();
          await fs.destroy();
        }
      });
    }
  }
}
