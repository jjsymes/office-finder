import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';

const NO_INNER_HTML_MESSAGE =
  'Do not assign innerHTML/outerHTML directly in extension UI (XSS risk). Build DOM nodes with document.createElement and textContent instead.';

export default tseslint.config(
  { ignores: ['dist/', 'build/', 'coverage/', 'node_modules/', '.build/', '.claude/', '.agents/'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['src/**/*.ts'],
    languageOptions: { globals: { ...globals.browser, chrome: 'readonly' } },
    rules: {
      'no-console': 'error',
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/ban-ts-comment': [
        'error',
        { 'ts-ignore': true, 'ts-nocheck': true, 'ts-expect-error': 'allow-with-description' },
      ],
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['node:*'],
              message: 'Extension code runs in Chrome/MV3, not Node.js. Use Web/Chrome APIs or pure TypeScript instead.',
            },
          ],
        },
      ],
      'no-restricted-syntax': [
        'error',
        {
          selector: "AssignmentExpression[left.property.name='innerHTML']",
          message: NO_INNER_HTML_MESSAGE,
        },
        {
          selector: "AssignmentExpression[left.property.name='outerHTML']",
          message: NO_INNER_HTML_MESSAGE,
        },
      ],
    },
  },
  {
    files: ['src/popup/google.ts'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: "AssignmentExpression[left.property.name='innerHTML']:not([left.object.name='template'])",
          message: NO_INNER_HTML_MESSAGE,
        },
        {
          selector: "AssignmentExpression[left.property.name='outerHTML']",
          message: NO_INNER_HTML_MESSAGE,
        },
      ],
    },
  },
  {
    files: ['src/core/**/*.ts', 'src/shared/**/*.ts', 'src/sources/**/*.ts', 'src/extract/**/*.ts'],
    rules: {
      'no-restricted-globals': [
        'error',
        {
          name: 'chrome',
          message:
            'Keep chrome.* API calls inside src/background/, src/popup/, or src/options/ shell adapters and inject them into pure modules.',
        },
      ],
    },
  },
  {
    files: ['tests/**/*.ts'],
    languageOptions: { globals: { ...globals.node, ...globals.jest } },
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: "CallExpression[callee.object.name=/^(?:describe|it|test)$/][callee.property.name='only']",
          message: 'Remove focused .only/fit/fdescribe calls so the full test suite runs.',
        },
        {
          selector: 'CallExpression[callee.name=/^(?:fit|fdescribe)$/]',
          message: 'Remove focused .only/fit/fdescribe calls so the full test suite runs.',
        },
      ],
    },
  },
  {
    files: ['*.js', '*.mjs', 'scripts/**/*.mjs'],
    languageOptions: { globals: globals.node },
    rules: { '@typescript-eslint/no-require-imports': 'off' },
  },
);
