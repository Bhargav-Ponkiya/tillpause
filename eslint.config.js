import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  // approval-email.js is the body of an n8n Code node, not a module. A unit test runs it.
  { ignores: ['node_modules', 'dist', 'proof', 'workflows/approval-email.js'] },
  js.configs.recommended,
  { files: ['**/*.ts'], extends: tseslint.configs.recommendedTypeChecked },
  { files: ['**/*.ts'], languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } } },
  { files: ['test/**'], rules: { '@typescript-eslint/no-floating-promises': 'off' } },
  { files: ['**/*.js', '**/*.mjs'], languageOptions: { globals: { process: 'readonly', URL: 'readonly' } } },
);
