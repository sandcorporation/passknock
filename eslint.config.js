import js from '@eslint/js';
import { defineConfig } from 'eslint/config';
import tseslint from 'typescript-eslint';

export default defineConfig(
  { ignores: ['**/dist/**', '**/test-results/**'] },
  js.configs.recommended,
  {
    files: ['**/*.ts'],
    extends: [tseslint.configs.recommendedTypeChecked],
    languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } },
  },
  {
    files: ['**/test/**/*.ts', 'e2e/**/*.spec.ts', 'e2e/fixtures.ts'],
    rules: {
      'no-restricted-globals': ['error', { name: 'setTimeout', message: '고정 대기 대신 사건을 기다린다.' }],
    },
  },
  {
    files: ['e2e/**/*.ts'],
    rules: {
      'no-restricted-properties': [
        'error',
        { property: 'waitForTimeout', message: '고정 대기 대신 사건을 기다린다.' },
      ],
    },
  },
);
