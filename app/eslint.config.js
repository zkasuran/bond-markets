// https://docs.expo.dev/guides/using-eslint/
const { defineConfig } = require('eslint/config')
const expoConfig = require('eslint-config-expo/flat')

module.exports = defineConfig([
  expoConfig,
  {
    ignores: ['dist/*'],
  },
  {
    files: ['**/*.test.{ts,tsx}'],
    rules: {
      // Native test doubles use require in jest.mock factories before imports.
      'import/first': 'off',
      '@typescript-eslint/no-require-imports': 'off',
    },
  },
])
