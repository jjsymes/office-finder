/** @jest-environment jsdom */
import { readGoogleResult, renderGoogleResult } from '../../src/popup/google';

const example = {
  text: 'Acme London\n10 Example Road. <img src=x> does not identify a team.',
  citations: [{ title: 'Acme <script> offices', url: 'https://acme.example/offices' }],
  suggestions: '<style>.chip { padding: 8px; } @media (prefers-color-scheme: dark) { .chip {color: #fff} }</style>' +
    '<div class="container"><svg class="logo" viewBox="0 0 8 8"><path d="M0 2L4 8" fill="#abc"/></svg>' +
    '<a class="chip" href="https://www.google.com/search?q=Acme">Acme</a></div>',
};

test('Gemini preserves answer and source text, renders separate Google suggestions, and keeps markup inert', () => {
  const result = renderGoogleResult(readGoogleResult(example));
  expect(result.querySelector('p')?.textContent).toBe(example.text);
  expect(result.querySelector('script, img, style')).toBeNull();
  const link = result.querySelector('a');
  expect(link?.textContent).toBe('Acme <script> offices');
  expect(link?.href).toBe('https://acme.example/offices');
  expect(link?.target).toBe('_blank');
  expect(link?.rel).toBe('noopener noreferrer');
  expect(result.lastElementChild?.tagName).toBe('DIV');
});

test.each([
  null, {}, { text: '' }, { citations: [] }, { suggestions: '' },
  { citations: [{title: 'Test', url: 'javascript:alert(1)'}] },
  { citations: [{title: 'Test', url: 'https://127.0.0.1/'}] },
])('rejects unsupported answers %p', invalid => {
  expect(() => readGoogleResult(invalid === null || !Object.keys(invalid).length ? invalid : { ...example, ...invalid })).toThrow();
});

test.each([
  '<script>alert(1)</script>',
  '<img src="https://fake.example/">',
  '<div onclick="alert(1)">Click</div>',
  '<style>@import "https://fake.example/";</style>',
  '<style>.chip { background: url(https://fake.example/) }</style>',
  '<style>:host { position: fixed }</style>',
  '<svg><foreignObject>external</foreignObject></svg>',
  '<a href="https://www.google.com.example.org/search">Click</a>',
  '<a href="javascript:alert(1)">Click</a>',
  '<a href="https://fake.example@www.google.com">Click</a>',
])('rejects active or untrusted suggestion markup before inserting it %p', extra => {
  expect(() => renderGoogleResult(readGoogleResult({ ...example, suggestions: example.suggestions + extra }))).toThrow();
});
