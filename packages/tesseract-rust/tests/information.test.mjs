import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { parseTesseract } from '../dist/index.js';

test('public parser returns advanced help and native parameter values', () => {
  assert.ok(parseTesseract(['--help-extra']).includes('OCR Engine modes (OEM)'));
  assert.ok(parseTesseract(['--help-psm']).includes('13  Raw line'));
  assert.ok(parseTesseract(['--help-oem']).includes('LSTM'));
  const parameters = parseTesseract(['--print-parameters', '-c', 'tessedit_char_whitelist=ABC']);
  assert.ok(parameters.startsWith('Tesseract parameters:\n'));
  assert.ok(parameters.includes('tessedit_char_whitelist\tABC\t'));
});

test('standalone CLI prints information and honors the model environment default', () => {
  const cli = new URL('../dist/tesseract-cli.js', import.meta.url).pathname;
  const help = spawnSync(process.execPath, [cli, '--tessdata-dir', '/missing', '--help-psm'], { encoding: 'utf8' });
  assert.equal(help.status, 0, help.stderr);
  assert.equal(help.stdout, parseTesseract(['--help-psm']));
  assert.equal(help.stderr, '');
  const languages = spawnSync(process.execPath, [cli, '--list-langs'], {
    encoding: 'utf8', env: { ...process.env, TESSDATA_PREFIX: new URL('../assets', import.meta.url).pathname },
  });
  assert.equal(languages.status, 0, languages.stderr);
  assert.equal(languages.stdout, 'List of available languages (2):\neng\nosd\n');
  assert.equal(languages.stderr, '');
});
