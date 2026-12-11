import { nonCodeDirectoryIgnores } from './scripts/lint-noncode-ignores.mjs';
import js from '@eslint/js';
import eslintConfigPrettier from 'eslint-config-prettier';
import globals from 'globals';
import tseslint from 'typescript-eslint';
import { fileURLToPath } from 'node:url';
import { loadBoundaries, lintExclusions } from './packages/safe-bash/scripts/integration-inputs.mjs';

const tsFiles = ['**/*.ts', '**/*.tsx', '**/*.mts', '**/*.cts'];
const jsFiles = ['**/*.js', '**/*.cjs', '**/*.mjs'];
const safeBashRoot = fileURLToPath(new URL('./packages/safe-bash/', import.meta.url));


function policyConfig(safeBashInputs) {
  return tseslint.config(
  {
    ignores: [
      'dist/**',
      '**/dist/**',
      'packages/git-rust/target/**',
      'packages/safe-bash-rust/target/**',
      'docs/**',
      '.snapshots/**',
      '.github/**',
      '.claude/**',
      '.husky/**',
      '.poe-code/**',
      '.codex/**',
      '.aws/**',
      '.cursor/**',
      '.tmp/**',
      '.turbo/**',
      'tmp/**',
      'out/**',
      'screenshots/**',
      'vscode-extension/out/**',
      'vscode-extension/node_modules/**',
      '**/*.d.ts',
      'packages/safe-playwright-cloudflare/src/browser-codegen.generated.js',
      'packages/safe-playwright-cloudflare/src/browser-provider.generated.js',
      'packages/safe-bash-command-git/src/wasm.generated.ts',
      // Generated codec artifacts are authenticated by media-codecs/scripts/verify.mjs.
      'packages/media-codecs/vendor/runtime.js',
      'packages/media-codecs/vendor/x264-encoder.js',
      'packages/git-rust/target/**',
      'packages/safe-bash-rust/target/**',
      'packages/safe-bash/src/commands/xan',
      ...safeBashInputs.files.map(path => `packages/safe-bash/${path}`),
      ...safeBashInputs.directories.map(path => `packages/safe-bash/${path}/**`),
      'output/**',
      ...nonCodeDirectoryIgnores,
    ],
  },
  {
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      globals: {
        ...globals.node,
      },
    },
  },
  {
    files: jsFiles,
    rules: {
      ...js.configs.recommended.rules,
      'no-control-regex': 'off',
    },
  },
  {
    files: tsFiles,
    extends: [
      js.configs.recommended,
      ...tseslint.configs.recommended,
      eslintConfigPrettier,
    ],
    rules: {
      '@typescript-eslint/no-unused-vars': [
        'warn',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^ignored' },
      ],
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-require-imports': 'off',
      'no-control-regex': 'off',
    },
  },
  {
    files: ['safe-bash', 'safe-bash-rust'].flatMap(directory =>
      jsFiles.map(pattern => `packages/${directory}/${pattern}`)),
    languageOptions: {
      ecmaVersion: 'latest',
    },
  },
  {
    files: [...jsFiles, ...tsFiles].map(pattern => `packages/safe-bash/${pattern}`),
    rules: {
      'no-empty': ['error', { allowEmptyCatch: true }],
      'no-useless-escape': ['error', { allowRegexCharacters: ['/', '[', '-'] }],
    },
  },
  {
    name: 'safe-bash/harness-unused-bindings',
    files: jsFiles.map(pattern => `packages/safe-bash/tests/${pattern}`),
    rules: {
      'no-unused-vars': ['error', { argsIgnorePattern: '^_', ignoreRestSiblings: true }],
    },
  },
  {
    // Pinned Emscripten output includes alternate browser and Asyncify branches.
    // Asset-copy checks authenticate these bytes before every package build.
    name: 'safe-bash/generated-sqlite-runtime',
    files: ['packages/safe-bash-sqlite-engine/src/native/native.mjs'],
    rules: {
      'no-unused-vars': 'off',
      'no-undef': 'off',
      'no-empty': 'off',
      'no-redeclare': 'off',
      'no-useless-escape': 'off',
      'no-fallthrough': 'off',
      'no-useless-catch': 'off',
      'no-constant-condition': 'off',
    },
  },
  {
    name: 'safe-bash/generated-sqlite-vfs',
    files: ['packages/safe-bash-sqlite-engine/src/native/vfs.mjs'],
    rules: { 'no-unused-vars': 'off' },
  },
  {
    // Frozen Emscripten branches and ABI bindings; build-platform verifies their hash.
    name: 'safe-bash/generated-node-runtime',
    files: ['packages/safe-bash-command-node/engine/loader.mjs'],
    rules: { 'no-unused-vars': 'off', 'no-undef': 'off', 'no-empty': 'off' },
  },
  {
    // Compiler output retains ABI bindings and intentional switch fallthrough.
    // Keep the authenticated artifacts parsed and all other rules enabled.
    name: 'safe-bash/generated-compression-codecs',
    files: [
      'packages/safe-bash-compression-engine/src/native/generated/bz2.mjs',
      'packages/safe-bash-compression-engine/src/native/generated/xz.mjs',
      'packages/safe-bash-compression-engine/src/native/generated/zstd.mjs',
    ],
    rules: {
      'no-unused-vars': 'off',
      'no-fallthrough': 'off',
    },
  },
  {
    name: 'safe-bash/deferred-construction',
    files: [
      'packages/safe-bash/src/commands/network/transport.ts',
      'packages/safe-bash/src/commands/regex-execution/ere/transport/validation.ts',
      'packages/safe-bash/src/commands/yq/index.ts',
    ],
    rules: {
      'prefer-const': ['error', { ignoreReadBeforeAssign: true }],
    },
  },
  {
    name: 'safe-bash/cancellation-cleanup-sentinel',
    files: [
      'packages/safe-bash/tests/shell/cancellation-stage1-20260827/extension-v1/cancellation-extension.test.ts',
    ],
    rules: {
      'prefer-const': ['error', { ignoreReadBeforeAssign: true }],
    },
  },
  {
    name: 'safe-bash/webdav-options-type-control',
    files: [
      'packages/safe-bash/tests/fs/webdav/directory-access-independent-20260828/typed-inputs.ts',
    ],
    rules: {
      '@typescript-eslint/no-empty-object-type': ['error', { allowObjectTypes: 'always' }],
    },
  },
  ...[
    {
      name: 'generator-session',
      files: [
        'src/commands/stream-format/shared.ts',
        'src/commands/stream-inspection/shared.ts',
        'src/commands/structured/query-core.ts',
      ],
      allowedNames: ['session'],
    },
    {
      name: 'stream-adapter',
      files: ['src/fs/s3/filesystem.ts'],
      allowedNames: ['adapter'],
    },
    {
      name: 'stream-and-accessor-filesystem',
      files: ['src/fs/webdav/webdav.ts', 'tests/fs/mount/allocation.test.ts'],
      allowedNames: ['filesystem'],
    },
    {
      name: 'ancestor-traversal',
      files: ['src/shell/arrays/ledger.ts'],
      allowedNames: ['root'],
    },
    {
      name: 'proxy-mutation-monitor',
      files: ['src/shell/arrays/state.ts'],
      allowedNames: ['monitor'],
    },
    {
      name: 'worker-receiver-observation',
      files: ['tests/commands/grep-aliases/safety.test.ts'],
      allowedNames: ['activeWorker'],
    },
    {
      name: 'invocation-receiver-observation',
      files: ['tests/commands/timeout-author-20260828/timeout.test.ts'],
      allowedNames: ['receiver', 'fallbackReceiver'],
    },
    {
      name: 'first-read-fixture-owner',
      files: ['tests/shell/first-read-owned-fixtures.ts'],
      allowedNames: ['fixture'],
    },
  ].map(({ name, files, allowedNames }) => ({
    name: `safe-bash/${name}`,
    files: files.map(file => `packages/safe-bash/${file}`),
    rules: {
      '@typescript-eslint/no-this-alias': ['error', { allowedNames }],
    },
  })),
  {
    name: 'safe-bash/throw-only-stream-fixtures',
    files: [
      'packages/safe-bash/tests/commands/bytes-stress/readonly.test.ts',
      'packages/safe-bash/tests/commands/bytes/encoding/codecs.test.ts',
      'packages/safe-bash/tests/commands/bytes/encoding/streaming.test.ts',
      'packages/safe-bash/tests/commands/du/helpers.ts',
      'packages/safe-bash/tests/commands/safejs/command.test.ts',
      'packages/safe-bash/tests/commands/time-env/sleep.test.ts',
      'packages/safe-bash/tests/commands/tree/behavior.test.ts',
      'packages/safe-bash/tests/commands/tree/safety.test.ts',
      'packages/safe-bash/tests/fs/authority-trust-review/authority.test.ts',
      'packages/safe-bash/tests/fs/s3/streaming.test.ts',
      'packages/safe-bash/tests/shell-stress/targeted-holdout/probes.ts',
    ],
    rules: {
      'require-yield': 'off',
    },
  },
  {
    name: 'safe-bash/suspended-stream-fixtures',
    files: [
      'packages/safe-bash/tests/commands/archive/lifecycle.test.ts',
      'packages/safe-bash/tests/commands/regex-execution/cleanup-registration/controls.test.ts',
      'packages/safe-bash/tests/shell/first-read-owned-fixtures.ts',
    ],
    rules: {
      'require-yield': 'off',
    },
  },
  {
    files: ['packages/safe-js/src/interp/arguments.ts'],
    rules: {
      'prefer-rest-params': 'off',
    },
  },
  {
    files: ['packages/agent-spawn/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['poe-code/src/*'],
              message: 'Import from poe-code public API, not src/',
            },
          ],
        },
      ],
    },
  }
);
}

export default policyConfig(lintExclusions(safeBashRoot, loadBoundaries(safeBashRoot)));
