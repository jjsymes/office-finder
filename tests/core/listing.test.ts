import { inferListingFromSnapshot, type PageSnapshot } from '../../src/core/listing';

function snapshot(overrides: Partial<PageSnapshot> = {}): PageSnapshot {
  return {
    url: 'https://www.linkedin.com/jobs/view/4012345678/',
    title: '',
    jsonLd: [],
    linkedin: null,
    meta: { siteName: null, ogTitle: null, description: null },
    ...overrides,
  };
}

describe('inferListingFromSnapshot', () => {
  describe('LinkedIn DOM inference', () => {
    it('reads company, location, workplace type, and linkedin sourceKey from a standard top card', () => {
      const result = inferListingFromSnapshot(
        snapshot({
          url: 'https://www.linkedin.com/jobs/search/?currentJobId=4012345678&keywords=engineer',
          linkedin: {
            jobId: '4012345678',
            companies: ['  Monzo Bank  '],
            locations: ['London, England, United Kingdom · Reposted 2 days ago · Over 100 people clicked apply'],
            workplaceTypes: ['Hybrid'],
          },
        }),
      );

      expect(result).toEqual({
        company: 'Monzo Bank',
        location: 'London, England, United Kingdom',
        workplaceType: 'Hybrid',
        sourceKey: 'linkedin:4012345678',
        source: 'linkedin-dom',
      });
    });

    it('skips noise strings in company and location candidates', () => {
      const result = inferListingFromSnapshot(
        snapshot({
          linkedin: {
            jobId: '12345',
            companies: ['', 'Follow', '12,000 followers', 'Stripe logo'],
            locations: [
              'Reposted 1 week ago · Over 100 applicants',
              'Stripe · Full-time · $150k/yr',
              '10,001+ employees · 500 followers · See who Stripe has hired for this role',
              'Show match details · Compare your skills · Your profile matches',
              'Promoted by hirer · Responses managed off LinkedIn',
              'Easy Apply',
              'Apply',
              'Save',
              'Share',
              'Follow',
              'Verified',
              'Job poster',
              'Meet the hiring team',
              '99+ results · How promoted jobs are ranked',
              'Jobs that match your profile · Based on your profile and the job criteria',
              'Determine your fit · You\'d be a top applicant',
              '12 company alumni work here',
              '60K GBP/yr - 80K GBP/yr',
              '110K GBP/yr',
              'Promoted by hirer · Dublin, County Dublin, Ireland · 3 days ago',
            ],
            workplaceTypes: ['On-site'],
          },
        }),
      );

      expect(result).toEqual({
        company: 'Stripe',
        location: 'Dublin, County Dublin, Ireland',
        workplaceType: 'On-site',
        sourceKey: 'linkedin:12345',
        source: 'linkedin-dom',
      });
    });

    it('formats remote roles without duplicating "(Remote)"', () => {
      expect(
        inferListingFromSnapshot(
          snapshot({
            linkedin: {
              jobId: '1',
              companies: ['Acme'],
              locations: ['London, England, United Kingdom · 1 day ago'],
              workplaceTypes: ['Remote'],
            },
          }),
        ),
      ).toMatchObject({ location: 'London, England, United Kingdom (Remote)', workplaceType: 'Remote' });

      expect(
        inferListingFromSnapshot(
          snapshot({
            linkedin: {
              jobId: '2',
              companies: ['Acme'],
              locations: ['United Kingdom (Remote) · 2 days ago'],
              workplaceTypes: ['Remote'],
            },
          }),
        ),
      ).toMatchObject({ location: 'United Kingdom (Remote)', workplaceType: 'Remote' });

      expect(
        inferListingFromSnapshot(
          snapshot({
            linkedin: {
              jobId: '3',
              companies: ['Acme'],
              locations: ['Remote · 4 hours ago'],
              workplaceTypes: ['Remote'],
            },
          }),
        ),
      ).toMatchObject({ location: 'Remote', workplaceType: 'Remote' });

      expect(
        inferListingFromSnapshot(
          snapshot({
            linkedin: {
              jobId: '4',
              companies: ['Acme'],
              locations: [],
              workplaceTypes: ['Remote'],
            },
          }),
        ),
      ).toMatchObject({ location: 'Remote', workplaceType: 'Remote' });
    });

    it('merges missing fields from JSON-LD on standalone LinkedIn job view pages', () => {
      const result = inferListingFromSnapshot(
        snapshot({
          url: 'https://www.linkedin.com/jobs/view/software-engineer-at-acme-99887766/',
          linkedin: {
            jobId: '99887766',
            companies: ['Acme'],
            locations: [],
            workplaceTypes: [],
          },
          jsonLd: [
            JSON.stringify({
              '@context': 'https://schema.org',
              '@type': 'JobPosting',
              hiringOrganization: { '@type': 'Organization', name: 'Acme' },
              jobLocation: {
                '@type': 'Place',
                address: { addressLocality: 'Manchester', addressRegion: 'England', addressCountry: 'GB' },
              },
            }),
          ],
        }),
      );

      expect(result).toEqual({
        company: 'Acme',
        location: 'Manchester, England, United Kingdom',
        workplaceType: null,
        sourceKey: 'linkedin:99887766',
        source: 'linkedin-dom',
      });
    });

    it('never mixes stale SSR JSON-LD or meta into a LinkedIn split-pane search page', () => {
      const partial = inferListingFromSnapshot(
        snapshot({
          url: 'https://www.linkedin.com/jobs/search/?currentJobId=222222',
          title: 'OldCo hiring Analyst in Paris, France | LinkedIn',
          linkedin: {
            jobId: '222222',
            companies: ['NewCo'],
            locations: [],
            workplaceTypes: [],
          },
          jsonLd: [
            JSON.stringify({
              '@type': 'JobPosting',
              hiringOrganization: { name: 'OldCo' },
              jobLocation: { address: { addressLocality: 'Paris', addressCountry: 'FR' } },
            }),
          ],
        }),
      );

      expect(partial).toEqual({
        company: 'NewCo',
        location: null,
        workplaceType: null,
        sourceKey: 'linkedin:222222',
        source: 'linkedin-dom',
      });

      const empty = inferListingFromSnapshot(
        snapshot({
          url: 'https://www.linkedin.com/jobs/search/?currentJobId=333333',
          linkedin: { jobId: '333333', companies: [], locations: [], workplaceTypes: [] },
          jsonLd: [
            JSON.stringify({
              '@type': 'JobPosting',
              hiringOrganization: { name: 'StaleCo' },
              jobLocation: { address: 'Berlin, Germany' },
            }),
          ],
        }),
      );

      expect(empty).toBeNull();
    });
  });

  describe('JSON-LD JobPosting inference', () => {
    it('extracts company and PostalAddress from @graph and normalises ISO country codes', () => {
      const result = inferListingFromSnapshot(
        snapshot({
          url: 'https://boards.greenhouse.io/acme/jobs/7654321?gh_jid=7654321&utm_source=linkedin',
          jsonLd: [
            '{ not valid json',
            JSON.stringify({
              '@context': 'https://schema.org',
              '@graph': [
                { '@type': 'WebPage', name: 'Careers' },
                {
                  '@type': ['JobPosting'],
                  hiringOrganization: { '@type': 'Organization', name: 'Acme Labs' },
                  jobLocation: [
                    {
                      '@type': 'Place',
                      address: {
                        '@type': 'PostalAddress',
                        addressLocality: 'New York',
                        addressRegion: 'NY',
                        addressCountry: { '@type': 'Country', name: 'US' },
                      },
                    },
                  ],
                },
              ],
            }),
          ],
        }),
      );

      expect(result).toEqual({
        company: 'Acme Labs',
        location: 'New York, NY, United States',
        workplaceType: null,
        sourceKey: 'https://boards.greenhouse.io/acme/jobs/7654321?gh_jid=7654321',
        source: 'json-ld',
      });
    });

    it('handles TELECOMMUTE postings with applicantLocationRequirements and string addresses', () => {
      const withRegion = inferListingFromSnapshot(
        snapshot({
          url: 'https://careers.example.com/jobs/123?ref=nav',
          jsonLd: [
            JSON.stringify({
              '@type': 'JobPosting',
              hiringOrganization: 'RemoteCorp',
              jobLocationType: 'TELECOMMUTE',
              applicantLocationRequirements: [{ '@type': 'Country', name: 'United Kingdom' }],
            }),
          ],
        }),
      );

      expect(withRegion).toEqual({
        company: 'RemoteCorp',
        location: 'United Kingdom (Remote)',
        workplaceType: 'Remote',
        sourceKey: 'https://careers.example.com/jobs/123#remotecorp|united kingdom (remote)',
        source: 'json-ld',
      });

      const bareRemote = inferListingFromSnapshot(
        snapshot({
          url: 'https://careers.example.com/jobs/124',
          jsonLd: [
            JSON.stringify({
              '@type': 'JobPosting',
              hiringOrganization: { name: 'RemoteCorp' },
              jobLocationType: 'TELECOMMUTE',
            }),
          ],
        }),
      );

      expect(bareRemote).toMatchObject({ company: 'RemoteCorp', location: 'Remote', workplaceType: 'Remote' });
    });

    it('handles top-level arrays and string address fields', () => {
      const result = inferListingFromSnapshot(
        snapshot({
          url: 'https://jobs.lever.co/example/abc-123',
          jsonLd: [
            JSON.stringify([
              {
                '@type': 'https://schema.org/JobPosting',
                hiringOrganization: { name: 'Example Co' },
                jobLocation: { address: 'Edinburgh, Scotland, United Kingdom' },
              },
            ]),
          ],
        }),
      );

      expect(result).toEqual({
        company: 'Example Co',
        location: 'Edinburgh, Scotland, United Kingdom',
        workplaceType: null,
        sourceKey: 'https://jobs.lever.co/example/abc-123#example co|edinburgh, scotland, united kingdom',
        source: 'json-ld',
      });
    });

    it('fingerprints same-URL SPA listings without a job ID while keeping explicit ID sourceKeys stable', () => {
      const spaUrl = 'https://jobs.example.com/board?utm_source=email';
      const first = inferListingFromSnapshot(
        snapshot({
          url: spaUrl,
          jsonLd: [
            JSON.stringify({
              '@type': 'JobPosting',
              hiringOrganization: { name: 'Alpha Corp' },
              jobLocation: { address: 'London, United Kingdom' },
            }),
          ],
        }),
      );
      const sameJobReloaded = inferListingFromSnapshot(
        snapshot({
          url: 'https://jobs.example.com/board?ref=bookmark',
          jsonLd: [
            JSON.stringify({
              '@type': 'JobPosting',
              hiringOrganization: { name: '  ALPHA CORP  ' },
              jobLocation: { address: 'London, United Kingdom' },
            }),
          ],
        }),
      );
      const second = inferListingFromSnapshot(
        snapshot({
          url: spaUrl,
          jsonLd: [
            JSON.stringify({
              '@type': 'JobPosting',
              hiringOrganization: { name: 'Beta Ltd' },
              jobLocation: { address: 'Bristol, United Kingdom' },
            }),
          ],
        }),
      );

      expect(first?.sourceKey).toBe('https://jobs.example.com/board#alpha corp|london, united kingdom');
      expect(sameJobReloaded?.sourceKey).toBe(first?.sourceKey);
      expect(second?.sourceKey).toBe('https://jobs.example.com/board#beta ltd|bristol, united kingdom');
      expect(second?.sourceKey).not.toBe(first?.sourceKey);

      const withQueryId = inferListingFromSnapshot(
        snapshot({
          url: 'https://jobs.example.com/board?jobId=9001&utm_source=email',
          jsonLd: [
            JSON.stringify({
              '@type': 'JobPosting',
              hiringOrganization: { name: 'Alpha Corp' },
              jobLocation: { address: 'London, United Kingdom' },
            }),
          ],
        }),
      );
      const withLinkedInId = inferListingFromSnapshot(
        snapshot({
          url: 'https://www.linkedin.com/jobs/search/?currentJobId=9002',
          linkedin: {
            jobId: '9002',
            companies: ['Alpha Corp'],
            locations: ['London, United Kingdom · 1 day ago'],
            workplaceTypes: [],
          },
        }),
      );

      expect(withQueryId?.sourceKey).toBe('https://jobs.example.com/board?jobId=9001');
      expect(withLinkedInId?.sourceKey).toBe('linkedin:9002');
    });
  });

  describe('meta fallback and non-job pages', () => {
    it('extracts company and location from LinkedIn hiring titles on /jobs/ pages', () => {
      const result = inferListingFromSnapshot(
        snapshot({
          url: 'https://www.linkedin.com/jobs/view/555666777/',
          meta: {
            siteName: 'LinkedIn',
            ogTitle: 'DeepMind hiring Research Engineer in London, England, United Kingdom | LinkedIn',
            description: null,
          },
        }),
      );

      expect(result).toEqual({
        company: 'DeepMind',
        location: 'London, England, United Kingdom',
        workplaceType: null,
        sourceKey: 'linkedin:555666777',
        source: 'meta',
      });
    });

    it('extracts company from "<Role> - <Company> | LinkedIn" on /jobs/ pages but ignores search titles', () => {
      const roleTitle = inferListingFromSnapshot(
        snapshot({
          url: 'https://www.linkedin.com/jobs/view/888999/',
          title: 'Staff Frontend Engineer - Figma | LinkedIn',
        }),
      );

      expect(roleTitle).toEqual({
        company: 'Figma',
        location: null,
        workplaceType: null,
        sourceKey: 'linkedin:888999',
        source: 'meta',
      });

      const searchTitle = inferListingFromSnapshot(
        snapshot({
          url: 'https://www.linkedin.com/jobs/view/888999/',
          title: '1,200+ Software Engineer - Remote jobs in London | LinkedIn',
        }),
      );

      expect(searchTitle).toBeNull();
    });

    it('extracts company and location from "<Role> at <Company> — <Location> | LinkedIn Jobs" titles on /jobs/view/ pages', () => {
      const result = inferListingFromSnapshot(
        snapshot({
          url: 'https://www.linkedin.com/jobs/view/4341596129/',
          title: 'Software Engineer III at JPMorganChase — Greater London, England, United Kingdom | LinkedIn Jobs',
        }),
      );

      expect(result).toEqual({
        company: 'JPMorganChase',
        location: 'Greater London, England, United Kingdom',
        workplaceType: null,
        sourceKey: 'linkedin:4341596129',
        source: 'meta',
      });
    });

    it('extracts company from "<Role> | <Company> | LinkedIn" titles on /jobs/view/ pages and ignores generic segments', () => {
      expect(
        inferListingFromSnapshot(
          snapshot({
            url: 'https://www.linkedin.com/jobs/view/4488969122/',
            title: 'Senior Software Engineer | Ticketmaster | LinkedIn',
          }),
        ),
      ).toEqual({
        company: 'Ticketmaster',
        location: null,
        workplaceType: null,
        sourceKey: 'linkedin:4488969122',
        source: 'meta',
      });

      expect(
        inferListingFromSnapshot(
          snapshot({
            url: 'https://www.linkedin.com/jobs/view/4488969122/',
            title: 'Senior Software Engineer (Remote, United Kingdom) | Ticketmaster | LinkedIn',
          }),
        ),
      ).toEqual({
        company: 'Ticketmaster',
        location: null,
        workplaceType: null,
        sourceKey: 'linkedin:4488969122',
        source: 'meta',
      });

      expect(
        inferListingFromSnapshot(
          snapshot({
            url: 'https://www.linkedin.com/jobs/view/4488969122/',
            title: 'Senior Software Engineer | Jobs | LinkedIn',
          }),
        ),
      ).toBeNull();

      expect(
        inferListingFromSnapshot(
          snapshot({
            url: 'https://www.linkedin.com/jobs/view/4488969122/',
            title: 'Senior Software Engineer | LinkedIn | LinkedIn',
          }),
        ),
      ).toBeNull();
    });

    it('returns null on non-job pages and non-job LinkedIn pages', () => {
      expect(
        inferListingFromSnapshot(
          snapshot({
            url: 'https://news.example.com/article/companies-hiring-engineers-in-london',
            title: 'Acme hiring engineers in London | News',
            meta: {
              siteName: 'News',
              ogTitle: 'Acme hiring engineers in London',
              description: 'A story about hiring.',
            },
            jsonLd: [JSON.stringify({ '@type': 'NewsArticle', headline: 'Hiring news' })],
          }),
        ),
      ).toBeNull();

      expect(
        inferListingFromSnapshot(
          snapshot({
            url: 'https://www.linkedin.com/feed/',
            title: 'Feed | LinkedIn',
            linkedin: { jobId: null, companies: [], locations: [], workplaceTypes: [] },
          }),
        ),
      ).toBeNull();
    });
  });
});
