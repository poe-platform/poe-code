import { spawn, spawnSync } from 'node:child_process';
import { unlinkSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { resolveCargoTargetDirectory } from '../../mcp-protocol-rust/scripts/cargo-target.mjs';

const packageDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const manifest = path.join(packageDirectory, 'Cargo.toml');
const options = {
  cwd: packageDirectory,
  env: {
    ...process.env,
    CARGO_TARGET_DIR: resolveCargoTargetDirectory(path.resolve(packageDirectory, '../..')),
    CARGO_INCREMENTAL: '0',
    RUST_TEST_THREADS: '1',
  },
  encoding: 'utf8',
  stdio: ['inherit', 'pipe', 'inherit'],
  maxBuffer: 64 * 1024 * 1024,
};

function check(result) {
  if (result.error) throw result.error;
  if (result.signal) throw new Error(`cargo was interrupted by ${result.signal}`);
  if (result.status !== 0) process.exit(result.status ?? 1);
}

const metadata = spawnSync('cargo', ['metadata', '--locked', '--no-deps', '--format-version=1', '--manifest-path', manifest], options);
check(metadata);
const pkg = JSON.parse(metadata.stdout).packages.find(pkg => path.resolve(pkg.manifest_path) === manifest);
if (!pkg) throw new Error(`Cargo did not report ${manifest}`);

async function test(args) {
  const child = spawn('cargo', ['test', '--locked', '--manifest-path', manifest, '--message-format=json', ...args], options);
  const result = new Promise(resolve => {
    child.once('error', error => resolve({error}));
    child.once('close', (status, signal) => resolve({status, signal}));
  });
  const executables = new Set();
  for await (const line of createInterface({input: child.stdout, crlfDelay: Infinity})) {
    let message;
    try {message = JSON.parse(line);} catch { /* Test output is ordinary text. */ }
    if (message?.reason === 'compiler-artifact') {
      if (message.package_id === pkg.id && message.profile.test && message.executable) executables.add(message.executable);
    } else if (message?.reason === 'compiler-message') {
      if (message.message.rendered) process.stderr.write(message.message.rendered);
    } else if (line && message?.reason !== 'build-finished' && message?.reason !== 'build-script-executed') {
      process.stdout.write(line + '\n');
    }
  }
  // Cargo links every selected target before running any tests. Bound those
  // duplicate runtime copies and remove only the executables Cargo reported.
  for (const executable of executables) unlinkSync(executable);
  check(await result);
}

await test(['--lib']);
const targets = pkg.targets.filter(target => target.kind.includes('test'));
for (let start = 0; start < targets.length; start += 8) {
  await test(targets.slice(start, start + 8).flatMap(target => ['--test', target.name]));
}
await test(['--doc']);
