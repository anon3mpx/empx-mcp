// @ts-check
import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['dist/**', 'node_modules/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', destructuredArrayIgnorePattern: '^_' },
      ],
      // Untyped SDK responses in the V1 tools; reported, not blocking.
      '@typescript-eslint/no-explicit-any': 'warn',
      // CommonJS package: require('../package.json') is deliberate (server.ts).
      '@typescript-eslint/no-require-imports': 'off',
      // `new Error(msg, { cause })` needs lib ES2022; tsconfig targets ES2020.
      'preserve-caught-error': 'off',
    },
  },
  {
    files: ['src/**/*.test.ts', 'src/test/testUtils.ts', 'src/**/testFixtures.ts', 'src/**/v2TestHarness.ts'],
    rules: { '@typescript-eslint/no-explicit-any': 'off' },
  },
);
