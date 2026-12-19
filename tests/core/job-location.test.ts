import { parseJobLocation } from '../../src/core/job-location';

describe('parseJobLocation', () => {
  it('reads the location from the top-card line, ignoring the posting details after "·"', () => {
    expect(parseJobLocation('London, England, United Kingdom · Reposted 1 week ago · Over 100 people clicked apply', 'Hybrid')).toEqual({
      city: 'London',
      region: 'England',
      country: 'United Kingdom',
      rawText: 'London, England, United Kingdom',
      isRemote: false,
    });
  });

  it.each([
    ['Greater London (On-site)', 'London', 'Greater London'],
    ['London Area, United Kingdom (Hybrid)', 'London', 'London Area, United Kingdom'],
    ['San Francisco Bay Area', 'San Francisco', 'San Francisco Bay Area'],
    ['Greater Seattle Area', 'Seattle', 'Greater Seattle Area'],
  ])('turns the metro area %p into the city %p', (line, city, rawText) => {
    expect(parseJobLocation(line, null)).toMatchObject({ city, rawText, isRemote: false });
  });

  it('treats a country-only location as having no city', () => {
    expect(parseJobLocation('United Kingdom', null)).toMatchObject({ city: null, country: 'United Kingdom', isRemote: false });
  });

  it('marks remote jobs and drops the city to skip the search', () => {
    expect(parseJobLocation('United Kingdom (Remote)', null)).toMatchObject({ city: null, country: 'United Kingdom', isRemote: true });
    expect(parseJobLocation('London, England, United Kingdom · 2 days ago', 'Remote')).toMatchObject({ city: null, isRemote: true });
  });

  it.each([null, '', '   ·  '])('returns null for the empty location %p', (line) => {
    expect(parseJobLocation(line, null)).toBeNull();
  });
});
