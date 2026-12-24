const js = require('@eslint/js');
const ts = require('typescript-eslint');

module.exports = ts.config(
  { ignores: ['**/node_modules/', '**/dist/', '**/coverage/', '**/cdk.out*/', 'android/', '**/*.js', '**/*.mjs', '**/*.d.ts'] },
  js.configs.recommended,
  ...ts.configs.recommended,
  {
    rules: {
      // AWS events and test doubles are loosely typed throughout
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-require-imports': 'off',
      // Shown as a warning, does not fail the check
      '@typescript-eslint/no-unused-vars': 'warn',
    },
  }
);
