import { nameVariants, normaliseCompanyName } from '../../src/core/page';

describe('normaliseCompanyName', () => {
  it('collapses whitespace and trims', () => {
    expect(normaliseCompanyName('  Acme \n  Corp  ')).toBe('Acme Corp');
  });
});

describe('nameVariants', () => {
  it('adds a variant without the legal-entity suffix', () => {
    expect(nameVariants('Acme, Inc.')).toEqual(['Acme, Inc.', 'Acme']);
    expect(nameVariants('Widgets Ltd')).toEqual(['Widgets Ltd', 'Widgets']);
    expect(nameVariants('Siemens AG')).toEqual(['Siemens AG', 'Siemens']);
  });

  it('returns a single variant when there is no suffix', () => {
    expect(nameVariants('Boston Consulting Group')).toEqual(['Boston Consulting Group']);
  });
});
