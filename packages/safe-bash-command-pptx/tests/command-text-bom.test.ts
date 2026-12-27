import { expect, it } from 'vitest';
import { createMemoryFuseFileSystem, writeFuseFile } from '@poe-code/safe-fs';
import { createCommandArguments } from 'safe-bash-contracts';
import { createPptxCommand } from '../src/index.js';
import { createPptxCommandEngine } from '../src/command-engine.js';
import { fixture, xml, tree } from './fixtures/validation.js';
import { storedArchive } from './fixtures/archive.js';

for (const value of ['alpha', '\ufeffalpha', 'a\ufefflpha', '\ufeff\ufeffalpha', '雪😀', '\ufeff']) {
  for (const operation of ['text', 'notes']) for (const json of [false, true]) {
    it(`preserves ${operation} ${json ? 'JSON' : 'plain'} text ${JSON.stringify(value)} through the default adapter`, async () => {
      const body = `<p:sp><p:nvSpPr><p:cNvPr id="3" name="Caption"/><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>${value}</a:t></a:r></a:p></p:txBody></p:sp>`;
      const volume = fixture({ 'slide.xml': '\ufeff' + xml('sld', tree('2', body)), 'notes.xml': '\ufeff' + xml('notes', tree('2', body)) });
      const bytes = storedArchive(Object.entries(volume.toJSON()).map(([path, text]) => ({ name: path.slice(6), bytes: new TextEncoder().encode(text!) })));
      const args = [operation, 'get', '/deck.pptx', '--slide', '1', ...(operation === 'text' ? ['--shape', 'Caption'] : []), ...(json ? ['--json'] : [])];
      const signal = new AbortController().signal;
      const expected = await createPptxCommandEngine().execute({ args: args.map(arg => new TextEncoder().encode(arg)), signal, readInput: async () => bytes });
      expect(expected.exitCode).toBe(0);
      const fs = createMemoryFuseFileSystem();
      try {
        await writeFuseFile(fs, '/deck.pptx', bytes);
        const argumentValues = createCommandArguments(args), chunks: Uint8Array[] = [];
        const result = await createPptxCommand().execute({ command: 'pptx', args: argumentValues.args, argumentValues, cwd: '/', env: {}, fs, signal,
          stdin: (async function* () {})(), stdout: { async write(bytes) { chunks.push(new Uint8Array(bytes)); } }, stderr: { async write() { throw new Error('unexpected diagnostic'); } } });
        expect(result.exitCode).toBe(0);
        const actual = Buffer.concat(chunks).toString('utf8');
        expect(actual).toBe(Buffer.from(expected.stdout).toString('utf8'));
        if (json) {
          const data = JSON.parse(actual).data;
          expect(operation === 'text' ? data.text : data.notes[0].text).toBe(value);
        } else expect(actual).toBe(operation === 'text' ? value : `1: ${value}\n`);
      } finally { await fs.destroy(); }
    });
  }
}
