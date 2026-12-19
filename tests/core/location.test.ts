import { normaliseCountry, parseLocationText } from '../../src/core/location';

describe('normaliseCountry', () => {
  it.each([
    ['US', 'United States'],
    ['gb', 'United Kingdom'],
    ['United States of America', 'United States'],
    ['USA', 'United States'],
    ['UK', 'United Kingdom'],
    ["People's Republic of China", 'China'],
    ['Germany', 'Germany'],
  ])('normalises %p to %p', (input, expected) => {
    expect(normaliseCountry(input)).toBe(expected);
  });

  it('returns null for blank input', () => {
    expect(normaliseCountry('  ')).toBeNull();
    expect(normaliseCountry(null)).toBeNull();
  });
});

describe('parseLocationText', () => {
  it('reads "City, Region, Country"', () => {
    expect(parseLocationText('San Francisco, California, United States')).toEqual({
      city: 'San Francisco',
      region: 'California',
      country: 'United States',
    });
  });

  it('recognises a trailing country name', () => {
    expect(parseLocationText('Berlin, Germany')).toEqual({ city: 'Berlin', region: null, country: 'Germany' });
  });

  it('treats a non-country second part as the region', () => {
    expect(parseLocationText('London, England')).toEqual({ city: 'London', region: 'England', country: null });
  });

  it('treats a single part as the city', () => {
    expect(parseLocationText(' London ')).toEqual({ city: 'London', region: null, country: null });
  });

  it('treats a single country name as the country', () => {
    expect(parseLocationText('United Kingdom')).toEqual({ city: null, region: null, country: 'United Kingdom' });
  });
});
