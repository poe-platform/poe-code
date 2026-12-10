import { mkdirFusePath, writeFuseFile, readFuseDirectory } from '@poe-platform/safe-fs/core';
import { Shell } from '@poe-platform/safe-bash/core';
import { sipsCommands, createIdentifyCommand } from '@poe-platform/safe-bash/commands/sips';
import { pandocCommands } from '@poe-platform/safe-bash/commands/pandoc';
import { shufCommands } from '@poe-platform/safe-bash/commands/shuf';
import sharp from '@poe-platform/safe-bash/sharp';
import { createMemoryFuseFileSystem } from '@poe-platform/safe-fs/core';

export async function verifyImagePandocShuf(backing) {
  const fs = createMemoryFuseFileSystem();
  const encoder = new TextEncoder();
  await mkdirFusePath(fs, '/spill');
  await writeFuseFile(fs, '/image.png', await sharp({ create: { width: 13, height: 7, channels: 4, background: 'blue' } }).png().toBuffer());
  await writeFuseFile(fs, '/input.md', encoder.encode('alpha\n\nbeta\n'));
  await writeFuseFile(fs, '/input.rtf', encoder.encode(String.raw`{\rtf1 hello}`));
  await writeFuseFile(fs, '/filter.lua', encoder.encode('function Str(el) return pandoc.Str(string.upper(el.text)) end'));
  await writeFuseFile(fs, '/entropy', new Uint8Array(128));
  const remote = backing?.createStorage(fs, backing.bucket);
  const calls = new Set();
  const filesystem = new Proxy(remote?.fs ?? fs, { get(target, key) {
    if (key === 'readFile' || key === 'writeFile') return () => { throw new Error('Whole-file I/O forbidden'); };
    const value = Reflect.get(target, key, target);
    return typeof value === 'function' ? (...args) => { calls.add(key); return value.apply(target, args); } : value;
  } });
  const shell = new Shell({ fs: filesystem, cwd: '/spill', env: { TMPDIR: '/spill' } })
    .use(sipsCommands()).use(pandocCommands()).use(shufCommands());
  shell.commands.register(createIdentifyCommand());
  try {
    for (const [source, expected] of [
      ['sips -r 90 -s format jpeg /image.png --out /image.jpg && identify -format "%m %wx%h" /image.jpg', 'JPEG 7x13'],
      ['pandoc -f markdown -t plain -L /filter.lua /input.md', 'ALPHA\n\nBETA\n'],
      ['shuf --random-source=/entropy -i7-10 -n3', '7\n8\n9\n'],
    ]) {
      const result = await shell.exec(source);
      if (result.exitCode !== 0 || !result.stdout.endsWith(expected)) throw new Error(source + ': ' + JSON.stringify(result));
    }
    const random = await shell.exec('shuf -i1-100 -n3');
    const selected = random.stdout.trim().split('\n').map(Number);
    if (random.exitCode !== 0 || selected.length !== 3 || new Set(selected).size !== 3 || selected.some(value => value < 1 || value > 100)) throw new Error('Default entropy: ' + JSON.stringify(random));
    const piped = await shell.exec('pandoc -f markdown -t plain -L /filter.lua /input.md | shuf --random-source=/entropy');
    if (piped.exitCode !== 0 || JSON.stringify(piped.stdout.split('\n').filter(Boolean).sort()) !== JSON.stringify(['ALPHA', 'BETA'])) throw new Error('Composed pipeline: ' + JSON.stringify(piped));
    const image = await sharp('/image.jpg', { filesystem }).resize(5, 9).png().toFile('/resized.png');
    if (image.width !== 5 || image.height !== 9) throw new Error('Injected image SDK');
    let rejected = false;
    try { await sharp('/image.jpg').metadata(); } catch { rejected = true; }
    if (!rejected) throw new Error('Ambient path accepted');
    if (!calls.has('read') || !calls.has('open') || !calls.has('release')) throw new Error('Missing injected retained file I/O');
    if ((await readFuseDirectory(fs, '/spill')).length !== 0) throw new Error('Working files leaked');
    if (remote) {
      const verifySpill = async (label, run) => {
        const before = { ...remote.events };
        await run();
        if (remote.events.opened <= before.opened || remote.events.writes <= before.writes || remote.events.reads <= before.reads)
          throw new Error(label + ': no external spill round trip');
        if (remote.events.opened !== remote.events.closed || (await backing.bucket.list({ limit: 1 })).objects.length)
          throw new Error(label + ': remote scratch leaked');
        if (remote.events.largestTransfer > 16384 || (await readFuseDirectory(fs, '/spill')).length)
          throw new Error(label + ': transfer window or namespace cleanup');
      };
      await verifySpill('Sips', async () => {
        const result = await shell.exec('sips -p 600 600 /image.png --out /padded.png && identify -format "%wx%h" /padded.png');
        if (result.exitCode !== 0 || !result.stdout.endsWith('600x600')) throw new Error(JSON.stringify(result));
      });
      // Exceed the default 1 MiB working cache so Lua must spill and replay.
      await writeFuseFile(fs, '/input.rtf', encoder.encode(String.raw`{\rtf1 ${'hello'.repeat(220000)}}`));
      await verifySpill('Pandoc Lua', async () => {
        const result = await shell.exec('pandoc -f rtf -t plain -L /filter.lua /input.rtf');
        if (result.exitCode !== 0 || result.stdout !== 'HELLO'.repeat(220000) + '\n') throw new Error(JSON.stringify(result));
      });
      await verifySpill('Shuf', async () => {
        let bytes = 0, largest = 0;
        const result = await shell.exec('shuf --random-source=/entropy', {
          captureOutput: false,
          stdin: (async function* () {
            // One record larger than the 1 MiB cache, generated with a fixed window.
            for (let index = 0; index < 128; index++) yield new Uint8Array(16384).fill(120);
            yield Uint8Array.of(10);
          })(),
          stdout: { async write(chunk) {
            largest = Math.max(largest, chunk.length);
            for (const byte of chunk) {
              if (byte !== (bytes === 2097152 ? 10 : 120)) throw new Error('Shuf output bytes differ');
              bytes++;
            }
            await Promise.resolve();
          } },
          stderr: { async write(chunk) { throw new Error(new TextDecoder().decode(chunk)); } },
        });
        if (result.exitCode !== 0 || bytes !== 2097153 || largest > 16384 || result.stdoutBytes.length)
          throw new Error('Shuf retained output or exceeded its streaming window');
      });
    }
    return { image: true, lua: true, entropy: true };
  } finally { await shell.dispose(); }
}
