import js from '@eslint/js';
import ts from 'typescript-eslint';
import hooks from 'eslint-plugin-react-hooks';
import globals from 'globals';
import { defineConfig } from 'eslint/config';

const code = ['electron/**/*.ts', 'src/**/*.{ts,tsx}', 'tests/**/*.ts', 'scripts/**/*.ts', 'vite.config.ts'];
const node = ['scripts/**/*.{mjs,cjs}', 'qa/*.cjs', 'build/*.cjs', 'eslint.config.mjs'];

export default defineConfig(
  {
    ignores: [
      'node_modules/',
      'dev-app/',
      'dist*/',
      'private/',
      'research/',
      'design/',
      'release/',
      'backup/',
      'qa/*/',
      'qa/{export-management-preview,printer-lan,management-extra}.cjs',
      'scripts/import-filament-increment.mjs',
    ],
  },
  {
    files: code,
    extends: [js.configs.recommended, ts.configs.recommended],
    rules: {
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrors: 'none', ignoreRestSiblings: true },
      ],
      'no-control-regex': 'off',
    },
  },
  {
    files: node,
    extends: [js.configs.recommended],
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
    rules: {
      'no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrors: 'none', ignoreRestSiblings: true },
      ],
      'no-control-regex': 'off',
    },
  },
  {
    files: ['src/**/*.{ts,tsx}'],
    plugins: { 'react-hooks': hooks },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'error',
      'no-eval': 'error',
      'no-new-func': 'error',
      'no-implied-eval': 'error',
    },
  },
  {
    files: ['electron/**/*.ts'],
    rules: { 'no-eval': 'error', 'no-new-func': 'error', 'no-implied-eval': 'error' },
  },
);
