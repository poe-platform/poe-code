import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, createIdentifyCommand, preloadImageMagickWasm } from './index.js';

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

// JPEG and exact RGBA recorded with ImageMagick 7.1.2-35 Q16-HDRI.
const jpeg = Buffer.from("/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/2wBDAQMDAwQDBAgEBAgQCwkLEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBD/wAARCAADAAMDAREAAhEBAxEB/8QAFAABAAAAAAAAAAAAAAAAAAAAB//EABwQAAICAgMAAAAAAAAAAAAAAAEDAgQABRESIf/EABUBAQEAAAAAAAAAAAAAAAAAAAYH/8QAHxEBAQABAwUBAAAAAAAAAAAAAQIDBAYRAAUHEiEV/9oADAMBAAIRAxEAPwA/29Cona3EqT1guwyERyfAJEDC2n8obs7DH5mg1jOHEsyM47SReD2uapA+ArwAHAB1fts+MNp737FoNyd80Zk1eqwYcuWyrxl5LxRV36Y6iBqlqvWTlVfq9f/Z", "base64");
const rgba = Buffer.from("e82b25ff126ae6ff1f67ddffef410effe92c0eff2362edff0fc578ffea3723ffdd3721ff", "hex");
function chunk(id: string, payload: Uint8Array): Buffer {
    const bytes = Buffer.alloc(8 + payload.length + payload.length % 2);
    bytes.write(id); bytes.writeUInt32BE(payload.length, 4); bytes.set(payload, 8);
    return bytes;
}
function djvu(...chunks: Uint8Array[]): Buffer {
    return Buffer.concat([Buffer.from("AT&T"), chunk("FORM", Buffer.concat([Buffer.from("DJVU"), ...chunks]))]);
}
const info = chunk("INFO", Buffer.from("000300031a0048001601", "hex"));
const background = chunk("BGjp", jpeg);

for (const input of ['/tiny.djvu', 'DJVU:/tiny.djvu', 'djvu:/input.bin', '/input.bin', '/plain.jpg']) test(`reads local JPEG background ${input}`, async () => {
    const fs = createMemoryFuseFileSystem(), bytes = djvu(info, chunk('ANTa', Uint8Array.of(42)), background);
    let stderr = '';
    try {
        for (const [path, data] of [['/tiny.djvu', bytes], ['/input.bin', bytes], ['/plain.jpg', jpeg]] as const) await writeFuseFile(fs, path, data);
        const result = await createMagickCommand().execute({ command: 'magick', fs, cwd: '/', env: {}, stdin: toByteSource(''),
            args: [input, '-depth', '8', '-write', 'RGBA:/out.raw', '-format', '%m:%w,%h;', 'info:/out.meta'],
            signal: AbortSignal.timeout(10000), stdout: { async write() {} },
            stderr: { async write(data) { stderr += new TextDecoder().decode(data); } } });
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stderr, '');
        assert.deepEqual(Buffer.from(await readFuseFile(fs, '/out.raw')), rgba);
        assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/out.meta')), `${input === '/plain.jpg' ? 'JPEG' : 'DJVU'}:3,3;`);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, '/tiny.djvu')), bytes);
        if (input === 'DJVU:/tiny.djvu') {
            let stdout = '';
            const identified = await createIdentifyCommand().execute({ command: 'identify', fs, cwd: '/', env: {}, stdin: toByteSource(''),
                args: ['-ping', '-format', '%m:%w,%h;', input], signal: AbortSignal.timeout(10000),
                stdout: { async write(data) { stdout += new TextDecoder().decode(data); } },
                stderr: { async write(data) { stderr += new TextDecoder().decode(data); } } });
            assert.equal(identified.exitCode, 0, stderr);
            assert.equal(stdout, 'DJVU:3,3;');
        }
    } finally { await fs.destroy(); }
});
test('rejects corrupt DJVU and exhausted resources without overwriting output', async () => {
    const fs = createMemoryFuseFileSystem(), valid = djvu(info, background);
    try {
        const oversized = Buffer.from(valid); oversized.writeUInt32BE(0xffffffff, 38);
        const mismatch = Buffer.from(info); mismatch.writeUInt16BE(4, 8);
        for (const [bytes, limits] of [
            [valid.subarray(0, -1), []], [oversized, []], [djvu(info), []], [djvu(info, background, background), []],
            [djvu(info, background, chunk('Sjbz', Uint8Array.of(0))), []],
            [djvu(mismatch, background), []], [djvu(info, info, background), []],
            [valid, ['-limit', 'memory', '0', '-limit', 'map', '0', '-limit', 'disk', '0']]
        ] as const) {
            await writeFuseFile(fs, '/tiny.djvu', bytes); await writeFuseFile(fs, '/out.raw', Uint8Array.of(42));
            const result = await createMagickCommand().execute({ command: 'magick', fs, cwd: '/', env: {}, stdin: toByteSource(''),
                args: [...limits, 'DJVU:/tiny.djvu', '-depth', '8', 'RGBA:/out.raw'],
                signal: AbortSignal.timeout(10000), stdout: { async write() {} }, stderr: { async write() {} } });
            assert.notEqual(result.exitCode, 0);
            assert.deepEqual(await readFuseFile(fs, '/out.raw'), Uint8Array.of(42));
        }
    } finally { await fs.destroy(); }
});
