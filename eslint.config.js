import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['dist/', 'coverage/', 'playwright-report/', 'test-results/', '.claude/'] },
  js.configs.recommended,
  ...tseslint.configs.strict,
  {
    languageOptions: {
      globals: { ...globals.browser, ...globals.worker },
    },
    rules: {
      eqeqeq: ['error', 'always'],
      '@typescript-eslint/consistent-type-imports': 'error',
      // The app runs without cross-origin isolation: no shared memory between threads (W8).
      'no-restricted-globals': ['error', 'SharedArrayBuffer'],
    },
  },
  {
    // The physics runs in the worker and in Vitest alike: no DOM, no Three.js, no clock, no
    // randomness (CLAUDE.md, Code Organisation; docs/spec.md, section 3, Determinism).
    files: ['src/physics/**/*.ts'],
    languageOptions: { globals: {} },
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            { group: ['three', 'three/*'], message: 'src/physics must not import Three.js.' },
          ],
        },
      ],
      'no-restricted-globals': [
        'error',
        'window',
        'self',
        'globalThis',
        'document',
        'navigator',
        'performance',
        'Date',
        'setTimeout',
        'setInterval',
        'requestAnimationFrame',
        'postMessage',
        'SharedArrayBuffer',
      ],
      'no-restricted-properties': [
        'error',
        {
          object: 'Math',
          property: 'random',
          message: 'Use a seeded generator (spec, section 3).',
        },
      ],
    },
  },
  {
    files: ['*.config.ts', '*.config.js', 'tests/e2e/**/*.ts'],
    languageOptions: { globals: { ...globals.node } },
  },
  prettier,
);
