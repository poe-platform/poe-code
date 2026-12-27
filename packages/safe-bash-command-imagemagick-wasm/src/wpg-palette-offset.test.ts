import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

// Independently authored 4x2 indexed images, checked against libwpg 0.3.4.
// Updated palettes also reference colors outside the replaced range.
const fixtures = [
  { name: 'v1-d4-s0-n2-prior0', source: '/1dQQxAAAAABFgEAAAAAAA8GAQCwBLAEDgoAAAIAUIwUk7F7Cw8EAAIABABIAEgABAEBAQEQAA==',
    pixels: 'UIwU/5Oxe/9QjBT/k7F7/1CMFP+TsXv/UIwU/5Oxe/8=' },
  { name: 'v1-d4-s0-n2-prior1', source: '/1dQQxAAAAABFgEAAAAAAA8GAQCwBLAEDjQAABAAAAAAEStHIlaOM4HVRKwcVddjZgKqdy3xiFg4mYN/qq7Gu9kNzARU3S+b7lri/4UpDgoAAAIAUIwUk7F7Cw8EAAIABABIAEgABAEBATQQAA==',
    pixels: 'UIwU/5Oxe/9QjBT/k7F7/1CMFP+TsXv/M4HV/0SsHP8=' },
  { name: 'v1-d4-s1-n2-prior0', source: '/1dQQxAAAAABFgEAAAAAAA8GAQCwBLAEDgoBAAIAUIwUk7F7Cw8EAAIABABIAEgABBISEhIQAA==',
    pixels: 'UIwU/5Oxe/9QjBT/k7F7/1CMFP+TsXv/UIwU/5Oxe/8=' },
  { name: 'v1-d4-s5-n2-prior0', source: '/1dQQxAAAAABFgEAAAAAAA8GAQCwBLAEDgoFAAIAUIwUk7F7Cw8EAAIABABIAEgABFZWVlYQAA==',
    pixels: 'UIwU/5Oxe/9QjBT/k7F7/1CMFP+TsXv/UIwU/5Oxe/8=' },
  { name: 'v1-d4-s7-n4-prior1', source: '/1dQQxAAAAABFgEAAAAAAA8GAQCwBLAEDjQAABAAAAAAEStHIlaOM4HVRKwcVddjZgKqdy3xiFg4mYN/qq7Gu9kNzARU3S+b7lri/4UpDhAHAAQAUIwUk7F71tbiGftJCw8EAAIABABIAEgABHiaeM0QAA==',
    pixels: 'UIwU/5Oxe//W1uL/GftJ/1CMFP+TsXv/zARU/90vm/8=' },
  { name: 'v1-d8-s0-n2-prior0', source: '/1dQQxAAAAABFgEAAAAAAA8GAQCwBLAEDgoAAAIAUIwUk7F7CxMEAAIACABIAEgACAABAAEAAQABEAA=',
    pixels: 'UIwU/5Oxe/9QjBT/k7F7/1CMFP+TsXv/UIwU/5Oxe/8=' },
  { name: 'v1-d8-s0-n2-prior1', source: '/1dQQxAAAAABFgEAAAAAAA8GAQCwBLAEDv8EAwAAAAEAAAARK0ciVo4zgdVErBxV12NmAqp3LfGIWDiZg3+qrsa72Q3MBFTdL5vuWuL/hSkQsHAh27cyBv5DMUVUXIxlh9N2shqH3WGYCKipM++6XjbLiX3ctMTt3wv+ClIPNZkgYOAxiydCtm5T4bVkDPx1N0OGYoqXjdGouBi541/KDqbbOe3sZDT9j3sOusIf5QkwEFBBO5dSZt5jkSV0vGyF57OWEvqnPUG4aIjJk8/avhbr6V38FKQNP+seajIvlXlAwMBR6wdiFk5zQZWEbNyVlyOmwmq37bHIGPjZQz/qbob7mc0MxBQd71suGqI/RelQcDBhm3dyxr6D8QWUHEylR5O2ctrHnSHYyGjp86/6HvYLST0cdIQtn8s+yhJP9VlgIKBxS+eCdi6ToXWkzLy19wPGIkrXTZHoeNj5ox8KzmYb+a0sJPQ9TztOeoJfpclw0BCB+1eSJp6jUeW0fCzFp3PW0rrn/QH4KEgJU48aftYrqR081GRN/6teKvJvVTmAgICRq8ei1g6zAVXELJzVV+Pmgir3rXEI2LgZA/8qLkY7WY1MhNRdrxtu2mJ/BamQMPChWzeyhn7DscXU3AzlB1P2MpoHXeEYiCgps2863rZLCf1cNERtX4t+itKPtRmg4GCxC6fCNu7TYTXkjHz1t8MG4goXDVEoOJg5Y99KjiZbuW1s5LR9D/uOOkKfZYmwkNDBuxfS5l7jEaX0POwFZzMWknonvcE46AhJE09aPpZrad18lCSNv2ue6rKvFfnAQEDRa4fils7zwRUE7FwVF6MmQuo3bTFImHhZw79q7gZ7GU2MRJSdb9uumiK/xWnQ8LDhG/fyRj4DcYUUnMwlxxM28lpHHaFYSOhpcy96nnaLyb2c9AStH0u+SpLPddngoCDxy2cC9q4TIfUkTDw1d4NGospXzRFo+Fh5I5+KTuabeS2spHS9z7vO+gLfJUnwUJABe9cSph4j0WU0/KxFJ/NWUjpnfYF4qMiJ0w+a/larKZ28VOTNfyveqnLv1bkOCgAAAgBQjBSTsXsLEwQAAgAIAEgASAAIAAEAAQABAwQQAA==',
    pixels: 'UIwU/5Oxe/9QjBT/k7F7/1CMFP+TsXv/M4HV/0SsHP8=' },
  { name: 'v1-d8-s1-n2-prior0', source: '/1dQQxAAAAABFgEAAAAAAA8GAQCwBLAEDgoBAAIAUIwUk7F7CxMEAAIACABIAEgACAECAQIBAgECEAA=',
    pixels: 'UIwU/5Oxe/9QjBT/k7F7/1CMFP+TsXv/UIwU/5Oxe/8=' },
  { name: 'v1-d8-s5-n2-prior0', source: '/1dQQxAAAAABFgEAAAAAAA8GAQCwBLAEDgoFAAIAUIwUk7F7CxMEAAIACABIAEgACAUGBQYFBgUGEAA=',
    pixels: 'UIwU/5Oxe/9QjBT/k7F7/1CMFP+TsXv/UIwU/5Oxe/8=' },
  { name: 'v1-d8-s7-n4-prior1', source: '/1dQQxAAAAABFgEAAAAAAA8GAQCwBLAEDv8EAwAAAAEAAAARK0ciVo4zgdVErBxV12NmAqp3LfGIWDiZg3+qrsa72Q3MBFTdL5vuWuL/hSkQsHAh27cyBv5DMUVUXIxlh9N2shqH3WGYCKipM++6XjbLiX3ctMTt3wv+ClIPNZkgYOAxiydCtm5T4bVkDPx1N0OGYoqXjdGouBi541/KDqbbOe3sZDT9j3sOusIf5QkwEFBBO5dSZt5jkSV0vGyF57OWEvqnPUG4aIjJk8/avhbr6V38FKQNP+seajIvlXlAwMBR6wdiFk5zQZWEbNyVlyOmwmq37bHIGPjZQz/qbob7mc0MxBQd71suGqI/RelQcDBhm3dyxr6D8QWUHEylR5O2ctrHnSHYyGjp86/6HvYLST0cdIQtn8s+yhJP9VlgIKBxS+eCdi6ToXWkzLy19wPGIkrXTZHoeNj5ox8KzmYb+a0sJPQ9TztOeoJfpclw0BCB+1eSJp6jUeW0fCzFp3PW0rrn/QH4KEgJU48aftYrqR081GRN/6teKvJvVTmAgICRq8ei1g6zAVXELJzVV+Pmgir3rXEI2LgZA/8qLkY7WY1MhNRdrxtu2mJ/BamQMPChWzeyhn7DscXU3AzlB1P2MpoHXeEYiCgps2863rZLCf1cNERtX4t+itKPtRmg4GCxC6fCNu7TYTXkjHz1t8MG4goXDVEoOJg5Y99KjiZbuW1s5LR9D/uOOkKfZYmwkNDBuxfS5l7jEaX0POwFZzMWknonvcE46AhJE09aPpZrad18lCSNv2ue6rKvFfnAQEDRa4fils7zwRUE7FwVF6MmQuo3bTFImHhZw79q7gZ7GU2MRJSdb9uumiK/xWnQ8LDhG/fyRj4DcYUUnMwlxxM28lpHHaFYSOhpcy96nnaLyb2c9AStH0u+SpLPddngoCDxy2cC9q4TIfUkTDw1d4NGospXzRFo+Fh5I5+KTuabeS2spHS9z7vO+gLfJUnwUJABe9cSph4j0WU0/KxFJ/NWUjpnfYF4qMiJ0w+a/larKZ28VOTNfyveqnLv1bkOEAcABABQjBSTsXvW1uIZ+0kLEwQAAgAIAEgASAAIBwgJCgcIDA0QAA==',
    pixels: 'UIwU/5Oxe//W1uL/GftJ/1CMFP+TsXv/zARU/90vm/8=' },
  { name: 'v2-d4-s0-n2-prior0', source: '/1dQQxAAAAABFgIAAAAAAAABABWwBLAEAAAAAACwBLAEAAAAALAEsAQADAAMAAACAFCMFACTsXsAABsADgAAAAAAALAEsARIAEgAAA4ACwQAAgADAQMBAQEBAAIAAA==',
    pixels: 'UIwU/5Oxe/9QjBT/k7F7/1CMFP+TsXv/UIwU/5Oxe/8=' },
  { name: 'v2-d4-s0-n2-prior1', source: '/1dQQxAAAAABFgIAAAAAAAABABWwBLAEAAAAAACwBLAEAAAAALAEsAQADABEAAAQAAAAAAARK0cAIlaOADOB1QBErBwAVddjAGYCqgB3LfEAiFg4AJmDfwCqrsYAu9kNAMwEVADdL5sA7lriAP+FKQAADAAMAAACAFCMFACTsXsAABsADgAAAAAAALAEsARIAEgAAA4ACwQAAgADAQMBAQE0AAIAAA==',
    pixels: 'UIwU/5Oxe/9QjBT/k7F7/1CMFP+TsXv/M4HV/0SsHP8=' },
  { name: 'v2-d4-s1-n2-prior0', source: '/1dQQxAAAAABFgIAAAAAAAABABWwBLAEAAAAAACwBLAEAAAAALAEsAQADAAMAQACAFCMFACTsXsAABsADgAAAAAAALAEsARIAEgAAA4ACwQAAgADAQMSEhISAAIAAA==',
    pixels: 'UIwU/5Oxe/9QjBT/k7F7/1CMFP+TsXv/UIwU/5Oxe/8=' },
  { name: 'v2-d4-s5-n2-prior0', source: '/1dQQxAAAAABFgIAAAAAAAABABWwBLAEAAAAAACwBLAEAAAAALAEsAQADAAMBQACAFCMFACTsXsAABsADgAAAAAAALAEsARIAEgAAA4ACwQAAgADAQNWVlZWAAIAAA==',
    pixels: 'UIwU/5Oxe/9QjBT/k7F7/1CMFP+TsXv/UIwU/5Oxe/8=' },
  { name: 'v2-d4-s7-n4-prior1', source: '/1dQQxAAAAABFgIAAAAAAAABABWwBLAEAAAAAACwBLAEAAAAALAEsAQADABEAAAQAAAAAAARK0cAIlaOADOB1QBErBwAVddjAGYCqgB3LfEAiFg4AJmDfwCqrsYAu9kNAMwEVADdL5sA7lriAP+FKQAADAAUBwAEAFCMFACTsXsA1tbiABn7SQAAGwAOAAAAAAAAsASwBEgASAAADgALBAACAAMBA3iaeM0AAgAA',
    pixels: 'UIwU/5Oxe//W1uL/GftJ/1CMFP+TsXv/zARU/90vm/8=' },
  { name: 'v2-d8-s0-n2-prior0', source: '/1dQQxAAAAABFgIAAAAAAAABABWwBLAEAAAAAACwBLAEAAAAALAEsAQADAAMAAACAFCMFACTsXsAABsADgAAAAAAALAEsARIAEgAAA4ADwQAAgAEAQcAAQABAAEAAQACAAA=',
    pixels: 'UIwU/5Oxe/9QjBT/k7F7/1CMFP+TsXv/UIwU/5Oxe/8=' },
  { name: 'v2-d8-s0-n2-prior1', source: '/1dQQxAAAAABFgIAAAAAAAABABWwBLAEAAAAAACwBLAEAAAAALAEsAQADAD/BAQAAAABAAAAABErRwAiVo4AM4HVAESsHABV12MAZgKqAHct8QCIWDgAmYN/AKquxgC72Q0AzARUAN0vmwDuWuIA/4UpABCwcAAh27cAMgb+AEMxRQBUXIwAZYfTAHayGgCH3WEAmAioAKkz7wC6XjYAy4l9ANy0xADt3wsA/gpSAA81mQAgYOAAMYsnAEK2bgBT4bUAZAz8AHU3QwCGYooAl43RAKi4GAC5418Ayg6mANs57QDsZDQA/Y97AA66wgAf5QkAMBBQAEE7lwBSZt4AY5ElAHS8bACF57MAlhL6AKc9QQC4aIgAyZPPANq+FgDr6V0A/BSkAA0/6wAeajIAL5V5AEDAwABR6wcAYhZOAHNBlQCEbNwAlZcjAKbCagC37bEAyBj4ANlDPwDqboYA+5nNAAzEFAAd71sALhqiAD9F6QBQcDAAYZt3AHLGvgCD8QUAlBxMAKVHkwC2ctoAx50hANjIaADp868A+h72AAtJPQAcdIQALZ/LAD7KEgBP9VkAYCCgAHFL5wCCdi4Ak6F1AKTMvAC19wMAxiJKANdNkQDoeNgA+aMfAArOZgAb+a0ALCT0AD1POwBOeoIAX6XJAHDQEACB+1cAkiaeAKNR5QC0fCwAxadzANbSugDn/QEA+ChIAAlTjwAaftYAK6kdADzUZABN/6sAXiryAG9VOQCAgIAAkavHAKLWDgCzAVUAxCycANVX4wDmgioA961xAAjYuAAZA/8AKi5GADtZjQBMhNQAXa8bAG7aYgB/BakAkDDwAKFbNwCyhn4Aw7HFANTcDADlB1MA9jKaAAdd4QAYiCgAKbNvADretgBLCf0AXDREAG1fiwB+itIAj7UZAKDgYACxC6cAwjbuANNhNQDkjHwA9bfDAAbiCgAXDVEAKDiYADlj3wBKjiYAW7ltAGzktAB9D/sAjjpCAJ9liQCwkNAAwbsXANLmXgDjEaUA9DzsAAVnMwAWknoAJ73BADjoCABJE08AWj6WAGtp3QB8lCQAjb9rAJ7qsgCvFfkAwEBAANFrhwDils4A88EVAATsXAAVF6MAJkLqADdtMQBImHgAWcO/AGruBgB7GU0AjESUAJ1v2wCumiIAv8VpANDwsADhG/cA8kY+AANxhQAUnMwAJccTADbyWgBHHaEAWEjoAGlzLwB6nnYAi8m9AJz0BACtH0sAvkqSAM912QDgoCAA8ctnAAL2rgATIfUAJEw8ADV3gwBGosoAV80RAGj4WAB5I58Aik7mAJt5LQCspHQAvc+7AM76AgDfJUkA8FCQAAF71wASph4AI9FlADT8rABFJ/MAVlI6AGd9gQB4qMgAidMPAJr+VgCrKZ0AvFTkAM1/KwDeqnIA79W5AAAMAAwAAAIAUIwUAJOxewAAGwAOAAAAAAAAsASwBEgASAAADgAPBAACAAQBBwABAAEAAQMEAAIAAA==',
    pixels: 'UIwU/5Oxe/9QjBT/k7F7/1CMFP+TsXv/M4HV/0SsHP8=' },
  { name: 'v2-d8-s1-n2-prior0', source: '/1dQQxAAAAABFgIAAAAAAAABABWwBLAEAAAAAACwBLAEAAAAALAEsAQADAAMAQACAFCMFACTsXsAABsADgAAAAAAALAEsARIAEgAAA4ADwQAAgAEAQcBAgECAQIBAgACAAA=',
    pixels: 'UIwU/5Oxe/9QjBT/k7F7/1CMFP+TsXv/UIwU/5Oxe/8=' },
  { name: 'v2-d8-s5-n2-prior0', source: '/1dQQxAAAAABFgIAAAAAAAABABWwBLAEAAAAAACwBLAEAAAAALAEsAQADAAMBQACAFCMFACTsXsAABsADgAAAAAAALAEsARIAEgAAA4ADwQAAgAEAQcFBgUGBQYFBgACAAA=',
    pixels: 'UIwU/5Oxe/9QjBT/k7F7/1CMFP+TsXv/UIwU/5Oxe/8=' },
  { name: 'v2-d8-s7-n4-prior1', source: '/1dQQxAAAAABFgIAAAAAAAABABWwBLAEAAAAAACwBLAEAAAAALAEsAQADAD/BAQAAAABAAAAABErRwAiVo4AM4HVAESsHABV12MAZgKqAHct8QCIWDgAmYN/AKquxgC72Q0AzARUAN0vmwDuWuIA/4UpABCwcAAh27cAMgb+AEMxRQBUXIwAZYfTAHayGgCH3WEAmAioAKkz7wC6XjYAy4l9ANy0xADt3wsA/gpSAA81mQAgYOAAMYsnAEK2bgBT4bUAZAz8AHU3QwCGYooAl43RAKi4GAC5418Ayg6mANs57QDsZDQA/Y97AA66wgAf5QkAMBBQAEE7lwBSZt4AY5ElAHS8bACF57MAlhL6AKc9QQC4aIgAyZPPANq+FgDr6V0A/BSkAA0/6wAeajIAL5V5AEDAwABR6wcAYhZOAHNBlQCEbNwAlZcjAKbCagC37bEAyBj4ANlDPwDqboYA+5nNAAzEFAAd71sALhqiAD9F6QBQcDAAYZt3AHLGvgCD8QUAlBxMAKVHkwC2ctoAx50hANjIaADp868A+h72AAtJPQAcdIQALZ/LAD7KEgBP9VkAYCCgAHFL5wCCdi4Ak6F1AKTMvAC19wMAxiJKANdNkQDoeNgA+aMfAArOZgAb+a0ALCT0AD1POwBOeoIAX6XJAHDQEACB+1cAkiaeAKNR5QC0fCwAxadzANbSugDn/QEA+ChIAAlTjwAaftYAK6kdADzUZABN/6sAXiryAG9VOQCAgIAAkavHAKLWDgCzAVUAxCycANVX4wDmgioA961xAAjYuAAZA/8AKi5GADtZjQBMhNQAXa8bAG7aYgB/BakAkDDwAKFbNwCyhn4Aw7HFANTcDADlB1MA9jKaAAdd4QAYiCgAKbNvADretgBLCf0AXDREAG1fiwB+itIAj7UZAKDgYACxC6cAwjbuANNhNQDkjHwA9bfDAAbiCgAXDVEAKDiYADlj3wBKjiYAW7ltAGzktAB9D/sAjjpCAJ9liQCwkNAAwbsXANLmXgDjEaUA9DzsAAVnMwAWknoAJ73BADjoCABJE08AWj6WAGtp3QB8lCQAjb9rAJ7qsgCvFfkAwEBAANFrhwDils4A88EVAATsXAAVF6MAJkLqADdtMQBImHgAWcO/AGruBgB7GU0AjESUAJ1v2wCumiIAv8VpANDwsADhG/cA8kY+AANxhQAUnMwAJccTADbyWgBHHaEAWEjoAGlzLwB6nnYAi8m9AJz0BACtH0sAvkqSAM912QDgoCAA8ctnAAL2rgATIfUAJEw8ADV3gwBGosoAV80RAGj4WAB5I58Aik7mAJt5LQCspHQAvc+7AM76AgDfJUkA8FCQAAF71wASph4AI9FlADT8rABFJ/MAVlI6AGd9gQB4qMgAidMPAJr+VgCrKZ0AvFTkAM1/KwDeqnIA79W5AAAMABQHAAQAUIwUAJOxewDW1uIAGftJAAAbAA4AAAAAAACwBLAESABIAAAOAA8EAAIABAEHBwgJCgcIDA0AAgAA',
    pixels: 'UIwU/5Oxe//W1uL/GftJ/1CMFP+TsXv/zARU/90vm/8=' },
];

for (const fixture of fixtures) for (const mode of ['filename', 'stdin']) {
  test(`WPG palette ${fixture.name} via ${mode}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const input = Buffer.from(fixture.source, 'base64');
    let stderr = '';
    try {
      await writeFuseFile(fs, '/input.wpg', input);
      await writeFuseFile(fs, '/out.rgba', Buffer.from('sentinel'));
      const result = await createMagickCommand().execute({
        command: 'magick', args: [mode === 'filename' ? 'wpg:/input.wpg' : 'wpg:-',
          '-depth', '8', 'rgba:/out.rgba'], fs, cwd: '/', env: {},
        stdin: toByteSource(mode === 'stdin' ? input : ''), signal: AbortSignal.timeout(10000),
        stdout: { async write() { assert.fail('unexpected stdout'); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.deepEqual({ exitCode: result.exitCode, stderr }, { exitCode: 0, stderr: '' });
      assert.deepEqual(Buffer.from(await readFuseFile(fs, '/out.rgba')), Buffer.from(fixture.pixels, 'base64'));
      assert.deepEqual(Buffer.from(await readFuseFile(fs, '/input.wpg')), input);
    } finally { await fs.destroy(); }
  });
}

for (const version of [1, 2]) for (const mode of ['filename', 'stdin']) {
  test(`WPG${version} rejects a short palette via ${mode}`, async () => {
    const fixture = fixtures.find(value => value.name === `v${version}-d4-s1-n2-prior0`)!;
    const input = Buffer.from(fixture.source, 'base64');
    // The record contains two colors; the count field now claims three.
    input.writeUInt16LE(3, version === 1 ? 28 : 47);
    const fs = createMemoryFuseFileSystem();
    let stderr = '';
    try {
      await writeFuseFile(fs, '/input.wpg', input);
      const result = await createMagickCommand().execute({
        command: 'magick', args: [mode === 'filename' ? 'wpg:/input.wpg' : 'wpg:-',
          '-depth', '8', 'rgba:/out.rgba'], fs, cwd: '/', env: {},
        stdin: toByteSource(mode === 'stdin' ? input : ''), signal: AbortSignal.timeout(10000),
        stdout: { async write() { assert.fail('unexpected stdout'); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.notEqual(result.exitCode, 0);
      assert.match(stderr, /invalid colormap index/i);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, '/input.wpg')), input);
    } finally { await fs.destroy(); }
  });
}
