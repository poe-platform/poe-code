import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { createCommandArguments, toByteSource } from 'safe-bash-contracts';
import { createRubyCommand, type RubyCommandsOptions } from './index.js';
import { baseline, mustache, rubyzip } from '../../safe-bash-ruby-libraries/dist/index.js';

async function execute(args: string[], options: RubyCommandsOptions = {}, stdin = '', suppliedFs?: ReturnType<typeof createMemoryFuseFileSystem>) {
  const fs = suppliedFs ?? createMemoryFuseFileSystem();
  try {
  const values = createCommandArguments(args);
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const result = await createRubyCommand(options).execute({
    command: 'ruby', args: values.args, argumentValues: values, cwd: '/', env: { MARK: 'guest' }, fs,
    stdin: toByteSource(stdin), stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr.push(bytes.slice()); } }, signal: new AbortController().signal,
  });
  return { ...result, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
  } finally { if (!suppliedFs) await fs.destroy(); }
}

test('Ruby executes real scripts, Unicode argv and binary virtual files', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, '/main.rb', new TextEncoder().encode('require "json"; File.binwrite("/bytes", [0,255,128].pack("C*")); puts JSON.generate([ARGV,ENV["MARK"],File.binread("/bytes").bytes])'));
    const result = await execute(['/main.rb', 'café 😀'], {}, '', fs);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), [['café 😀'], 'guest', [0, 255, 128]]);
    assert.deepEqual(await readFuseFile(fs, '/bytes'), Uint8Array.of(0, 255, 128));
  } finally { await fs.destroy(); }
});

test('stdin, stderr and exit statuses reach the caller', async () => {
  const result = await execute(['-e', 'STDOUT.write(STDIN.read.upcase); STDERR.write("diagnostic"); exit 7'], {}, 'hello');
  assert.equal(result.exitCode, 7, result.stderr);
  assert.equal(result.stdout, 'HELLO');
  assert.equal(result.stderr, 'diagnostic');
  assert.equal((await execute(['-'], {}, 'puts 6 * 7')).stdout, '42\n');
});

test('a deadline terminates a tight Ruby loop', async () => {
  const result = await execute(['-e', 'loop {}'], { limits: { timeoutMs: 1000 } });
  assert.notEqual(result.exitCode, 0);
  assert.match(result.stderr, /deadline/);
});

test('output bounds stop an interpreter that keeps writing', async () => {
  const result = await execute(['-e', 'loop { STDOUT.write("x" * 1000) }'], { limits: { outputBytes: 100 } });
  assert.notEqual(result.exitCode, 0);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /output/);
});

test('guest Ruby cannot load host JavaScript or host files', async () => {
  const result = await execute(['-e', 'begin; require "js"; rescue LoadError; puts "no js"; end; puts File.exist?("/etc/passwd")']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, 'no js\nfalse\n');
});

test('bundled gems perform real template, Markdown, XML, CSV, PNG and ZIP workflows', async () => {
  const result = await execute(['-e', `
require 'json'; require 'mustache'; require 'kramdown'; require 'rexml/document'
require 'csv'; require 'chunky_png'; require 'zip'
File.write('/table.csv', CSV.generate_line(['a,b', 'café']))
image = ChunkyPNG::Image.new(2, 3, ChunkyPNG::Color.rgb(255, 0, 0))
image.save('/image.png')
png = ChunkyPNG::Image.from_file('/image.png')
archive = Zip::OutputStream.write_buffer { |z| z.put_next_entry('hello.txt'); z.write('hello zip') }.string
File.binwrite('/archive.zip', archive)
zip = Zip::InputStream.new(StringIO.new(File.binread('/archive.zip'))); zip.get_next_entry
puts JSON.generate([Mustache.render('Hello {{name}}', name: 'Ruby'), Kramdown::Document.new('**bold**').to_html.strip,
REXML::Document.new('<root><item>42</item></root>').root.elements['item'].text,
CSV.read('/table.csv')[0], [png.width, png.height], zip.read])
  `], { libraries: baseline });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), ['Hello Ruby', '<p><strong>bold</strong></p>', '42', ['a,b', 'café'], [2,3], 'hello zip']);
});

test('baseline highlights Markdown code with Rouge and preserves plain Markdown', async () => {
  const result = await execute(['-e', `require 'json'; require 'kramdown'
puts JSON.generate([
  Kramdown::Document.new("~~~~ ruby\\nputs 42\\n~~~~\\n", syntax_highlighter: :rouge).to_html,
  Kramdown::Document.new('**bold**').to_html
])`], { libraries: baseline });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, '');
  assert.deepEqual(JSON.parse(result.stdout), [
    '<div class="language-ruby highlighter-rouge"><div class="highlight"><pre class="highlight"><code><span class="nb">puts</span> <span class="mi">42</span>\n</code></pre></div></div>\n',
    '<p><strong>bold</strong></p>\n',
  ]);
});

test('unselected third-party gems are absent', async () => {
  const result = await execute(['-e', 'require "mustache"; begin; require "chunky_png"; rescue LoadError; puts "not selected"; end'], { libraries: [mustache] });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, 'not selected\n');
});

test('RubyGems preserves upstream specifications and discovers bundled executables', async () => {
  const result = await execute(['-e', `
require 'json'
mustache = Gem::Specification.find_by_name('mustache')
puts JSON.generate([mustache.executables, mustache.licenses, mustache.summary,
  mustache.required_ruby_version.to_s, mustache.files.include?('bin/mustache'),
  %w[mustache kramdown].map { |name| path = Gem.bin_path(name, name); [path, File.file?(path)] },
  Gem::Specification.find_by_name('csv').require_paths])
`], { libraries: baseline });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, '');
  assert.deepEqual(JSON.parse(result.stdout), [
    ['mustache'], ['MIT'], 'Mustache is a framework-agnostic way to render logic-free views.',
    '>= 2.0', true,
    [['/.ruby-libraries/gems/mustache-1.1.3/bin/mustache', true],
      ['/.ruby-libraries/gems/kramdown-2.6.1/bin/kramdown', true]],
    ['lib'],
  ]);
});

test('a deadline cancels a stalled library loader before starting Ruby', { timeout: 1000 }, async () => {
  const result = await execute(['-e', 'puts 1'], { libraries: [{ stalled: () => new Promise(() => {}) }], limits: { timeoutMs: 20 } });
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /deadline/);
});

test('file size limits reject sparse writes and truncation', async () => {
  for (const source of ['File.open("/large", "w") { |f| f.truncate(1000000) }', 'File.open("/large", "w") { |f| f.seek(1000000); f.write("x") }']) {
    const result = await execute(['-e', source], { limits: { fileBytes: 1024 } });
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /file.*limit/);
  }
});

test('rubyzip creates and reopens ordinary virtual ZIP paths', async () => {
  const result = await execute(['-e', `require 'zip'; Dir.mkdir('/scratch'); ENV['TMPDIR']='/scratch';
Zip::File.open('/archive.zip', create: true) { |z| z.get_output_stream('a.txt') { |s| s.write('hello zip') } }
Zip::File.open('/archive.zip') { |z| puts z.read('a.txt') }`], { libraries: baseline });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, 'hello zip\n');
});

for (const [name, edit, options, expected] of [
  ['read-only', '', '', { one: 'old' }],
  ['add', "z.get_output_stream('two') { |out| out.write('added') }", '', { one: 'old', two: 'added' }],
  ['replace', "z.get_output_stream('one') { |out| out.write('new') }", '', { one: 'new' }],
  ['remove', "z.remove('one')", '', {}],
  ['without restoring permissions', "z.get_output_stream('one') { |out| out.write('new') }", ', restore_permissions: false', { one: 'new' }],
] as const) {
  test(`selected rubyzip completes ${name} on an existing virtual archive`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      const created = await execute(['-e', `require 'zip'
Dir.mkdir('/scratch'); ENV['TMPDIR'] = '/scratch'
Zip::File.open('/archive.zip', create: true) { |z| z.get_output_stream('one') { |out| out.write('old') } }
puts 'created'`], { libraries: [rubyzip] }, '', fs);
      assert.equal(created.exitCode, 0, created.stderr);
      assert.equal(created.stdout, 'created\n');
      const original = await readFuseFile(fs, '/archive.zip');

      const updated = await execute(['-e', `require 'zip'; ENV['TMPDIR'] = '/scratch'
Zip::File.open('/archive.zip'${options}) { |z| ${edit} }
puts 'done'
puts Dir.children('/scratch').length`], { libraries: [rubyzip] }, '', fs);
      assert.equal(updated.exitCode, 0, updated.stderr);
      assert.equal(updated.stdout, 'done\n0\n');
      if (name === 'read-only') assert.deepEqual(await readFuseFile(fs, '/archive.zip'), original);

      const readback = await execute(['-e', `require 'zip'; require 'json'
contents = {}
Zip::File.open('/archive.zip') { |z| z.each { |entry| contents[entry.name] = entry.get_input_stream.read } }
puts JSON.generate(contents)`], { libraries: [rubyzip] }, '', fs);
      assert.equal(readback.exitCode, 0, readback.stderr);
      assert.deepEqual(JSON.parse(readback.stdout), expected);
    } finally { await fs.destroy(); }
  });
}

for (const [operation, error, expected] of [
  ['chmod', 'ENOSYS', 'done'],
  ['chmod', 'EACCES', 'EACCES'],
  ['rename', 'ENOSYS', 'ENOSYS'],
]) {
  test(`rubyzip handles ${operation} ${error} only at the unsupported permission step`, async () => {
    const result = await execute(['-e', `require 'zip'
Dir.mkdir('/scratch'); ENV['TMPDIR'] = '/scratch'
Zip::File.open('/archive.zip', create: true) { |z| z.get_output_stream('one') { |out| out.write('old') } }
def File.${operation}(*)
  raise Errno::${error}
end
begin
  Zip::File.open('/archive.zip') { |z| z.get_output_stream('one') { |out| out.write('new') } }
  puts 'done'
rescue Errno::${error}
  puts '${error}'
end
begin
  File.${operation}('/archive.zip', '/other.zip')
rescue Errno::${error}
  puts 'unchanged File API'
end
puts Dir.children('/scratch').length`], { libraries: [rubyzip] });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, `${expected}\nunchanged File API\n0\n`);
  });
}

test('cancellation retires a Ruby worker blocked on cooperative stdin', async () => {
  const fs = createMemoryFuseFileSystem();
  const controller = new AbortController();
  const reason = new Error('cancel stdin');
  let returned = false;
  const input = { [Symbol.asyncIterator]() { return {
    next: () => new Promise<IteratorResult<Uint8Array>>((_resolve, reject) => {
      controller.signal.addEventListener('abort', () => reject(reason), { once: true });
      controller.abort(reason);
    }),
    async return() { returned = true; return { done: true as const, value: undefined }; },
  }; } };
  try {
    const values = createCommandArguments(['-e', 'STDIN.read']);
    await assert.rejects(createRubyCommand().execute({ command: 'ruby', args: values.args, argumentValues: values, fs, cwd: '/', env: {},
      stdin: input, stdout: { async write() {} }, stderr: { async write() {} }, signal: controller.signal }), error => error === reason);
    assert.ok(returned);
  } finally { await fs.destroy(); }
});
