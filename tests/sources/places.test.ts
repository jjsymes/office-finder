import { autocompletePlaces, searchOffices } from '../../src/sources/places';
import { loadJsonFixture } from '../helpers/load-fixture';

const london = 'London, England, United Kingdom';
const office = {
  displayName: { text: 'Acme London' },
  id: 'london-1',
  formattedAddress: '10 Finsbury Square, London EC2A 1AF, UK',
  addressComponents: [
    { longText: 'London', types: ['postal_town'] },
    { longText: 'United Kingdom', shortText: 'GB', types: ['country', 'political'] },
  ],
};

function search(response: unknown, location = london, company = 'Acme Corp') {
  return searchOffices(company, location, 'test-key', async () => response);
}

describe('searchOffices', () => {
  it('requests one page for the advertised location, even if Google offers more results', async () => {
    const fetchJson = jest.fn().mockResolvedValue({ places: [office], nextPageToken: 'more' });
    await searchOffices('Acme Corp', london, 'test-key', fetchJson);

    expect(fetchJson).toHaveBeenCalledTimes(1);
    expect(fetchJson).toHaveBeenCalledWith('https://places.googleapis.com/v1/places:searchText', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': 'test-key',
        'X-Goog-FieldMask': 'places.id,places.displayName,places.formattedAddress,places.addressComponents,places.businessStatus,places.types',
      },
      body: JSON.stringify({ textQuery: 'Acme Corp office, London, England, United Kingdom', languageCode: 'en', pageSize: 20 }),
    });
  });

  it('keeps an exact Maps ID, display name, address, and postal town when present', async () => {
    await expect(search({ places: [office] })).resolves.toEqual([{
      name: 'Acme London', placeId: 'london-1', city: 'London', country: 'United Kingdom', address: office.formattedAddress,
    }]);
  });

  it('matches without legal suffixes and excludes foreign headquarters and unrelated businesses', async () => {
    await expect(search(loadJsonFixture('places-response.json'), 'London, UK', 'Acme Corp, Inc.')).resolves.toEqual([{
      name: 'Acme Corp London Office', city: 'London', country: 'United Kingdom', placeId: null, address: office.formattedAddress,
    }]);
  });

  it('keeps separate offices in the same city and ranks a locality match above a suburb while preserving ties', async () => {
    const suburb = {
      ...office, id: 'suburb', formattedAddress: '42 London Road, Slough, UK',
      addressComponents: [{ longText: 'Slough', types: ['locality'] }],
    };
    const second = { ...office, id: 'london-2', formattedAddress: '12 Finsbury Square, London EC2A 1AF, UK' };
    const results = await search({ places: [suburb, second, office] }, 'Greater London, United Kingdom');
    expect(results.map(result => result.placeId)).toEqual(['london-2', 'london-1', 'suburb']);
  });

  it('deduplicates alternate labels at one address and repeated IDs, retaining distinct places without IDs', async () => {
    const places = [
      office,
      { ...office, id: 'different-id', formattedAddress: '10 FINSBURY SQUARE London EC2A 1AF UK' },
      { ...office, formattedAddress: '10 Finsbury Sq, London' },
      { displayName: { text: 'Acme' }, formattedAddress: '11 Finsbury Square, London' },
      { displayName: { text: 'Acme' }, formattedAddress: '12 Finsbury Square, London' },
    ];
    const results = await search({ places });
    expect(results.map(result => result.address)).toEqual([office.formattedAddress, '11 Finsbury Square, London', '12 Finsbury Square, London']);
  });

  it.each(['atm', 'store', 'restaurant', 'clothing_store', 'supermarket', 'cafe'])('drops a customer-facing %s', async type => {
    await expect(search({ places: [{ ...office, types: [type] }] })).resolves.toEqual([]);
  });

  it('keeps an explicit office even if the business also has a retail type', async () => {
    await expect(search({ places: [{ ...office, types: ['store', 'corporate_office'] }] })).resolves.toHaveLength(1);
  });

  it('rejects a closed office, a partial company name, and results without a mappable address', async () => {
    const places = [
      { ...office, businessStatus: 'CLOSED_PERMANENTLY' },
      { ...office, displayName: { text: 'Acmeology' } },
      { ...office, displayName: { text: 'A different business' } },
      { ...office, formattedAddress: ' ' },
      { ...office, formattedAddress: 'London, UK' },
      { ...office, displayName: {} },
    ];
    await expect(search({ places })).resolves.toEqual([]);
  });

  it('keeps temporarily closed locations and uses country codes if names are missing', async () => {
    const withCode = { ...office, businessStatus: 'CLOSED_TEMPORARILY', addressComponents: [{ shortText: 'GB', types: ['country'] }] };
    const results = await search({ places: [withCode] });
    expect(results.map(result => result.country)).toEqual(['United Kingdom']);
  });

  it('discards a foreign address even when the country is only in the formatted address', async () => {
    const foreign = { ...office, addressComponents: [], formattedAddress: '7 Main St, London, Ontario, Canada' };
    await expect(search({ places: [foreign] })).resolves.toEqual([]);
  });

  it('drops a city-only result without address components', async () => {
    await expect(search({ places: [{ ...office, addressComponents: [], formattedAddress: 'London, UK' }] })).resolves.toEqual([]);
  });

  it.each([{}, { places: [] }])('accepts an empty Google result %p', async response => {
    await expect(search(response)).resolves.toEqual([]);
  });

  it.each([null, [], { places: 'nope' }, { error: { message: 'bad request' } }, { malformed: true }])('rejects an invalid response %p', async response => {
    await expect(search(response)).rejects.toThrow();
  });

  it('propagates network errors so the user can retry', async () => {
    const fetchJson = jest.fn().mockRejectedValue(new Error('Offline'));
    await expect(searchOffices('Acme Corp', london, 'test-key', fetchJson)).rejects.toThrow('Offline');
  });
});

describe('autocompletePlaces', () => {
  it('skips requests shorter than 3 characters and parses placeId and text suggestions', async () => {
    const fetchJson = jest.fn().mockResolvedValue({
      suggestions: [
        { placePrediction: { placeId: 'ChIJ-1', text: { text: 'Clapham Junction Station, London, UK' } } },
        { placePrediction: { placeId: 'ChIJ-1', text: { text: 'Duplicate ignored' } } },
        { placePrediction: { placeId: 'ChIJ-2', text: { text: 'Clapham Common, London, UK' } } },
      ],
    });

    await expect(autocompletePlaces('Cl', 'test-key', fetchJson)).resolves.toEqual([]);
    expect(fetchJson).not.toHaveBeenCalled();

    const suggestions = await autocompletePlaces('Clapham', 'test-key', fetchJson);
    expect(suggestions).toEqual([
      { placeId: 'ChIJ-1', text: 'Clapham Junction Station, London, UK' },
      { placeId: 'ChIJ-2', text: 'Clapham Common, London, UK' },
    ]);
    expect(fetchJson).toHaveBeenCalledWith('https://places.googleapis.com/v1/places:autocomplete', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': 'test-key',
        'X-Goog-FieldMask': 'suggestions.placePrediction.placeId,suggestions.placePrediction.text',
      },
      body: JSON.stringify({ input: 'Clapham', languageCode: 'en' }),
    });
  });
});
