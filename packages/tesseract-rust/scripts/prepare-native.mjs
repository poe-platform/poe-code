import { readdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const directory = fileURLToPath(new URL('../dist/', import.meta.url));
const files = new Set(readdirSync(directory));
const targets = ['darwin-arm64', 'darwin-x64', 'linux-arm64', 'linux-x64'];
const available = targets.filter(target => files.has(`poe-tesseract-${target}.node`));
if (!available.length || process.argv.includes('--release') && available.length !== targets.length) {
  throw new Error('Build the OCR binaries before preparing the native loader: ' + targets.filter(target => !available.includes(target)).join(', '));
}
writeFileSync(new URL('../dist/native-loader.js', import.meta.url), `import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
export function loadNative() {
  if (process.platform === 'linux' && !process.report?.getReport().header.glibcVersionRuntime) {
    throw new Error('OCR requires glibc on Linux; musl is not supported.');
  }
  switch (process.platform + '-' + process.arch) {
${available.map(target => `    case '${target}': return require('./poe-tesseract-${target}.node');`).join('\n')}
    default: throw new Error('OCR is not available for ' + process.platform + '-' + process.arch);
  }
}
`);
