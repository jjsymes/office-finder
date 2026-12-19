import { searchWithAnthropic } from '../../../src/sources/research/anthropic';
import { instructions, publicSource } from '../../../src/sources/research/evidence';
import { searchWithGemini } from '../../../src/sources/research/gemini';
import { searchWithOpenAI } from '../../../src/sources/research/openai';
import { ResearchHttpError } from '../../../src/sources/research/request';
import type { ProviderRequestOptions } from '../../../src/sources/research/types';

const query = { company: 'Acme', location: 'London', clue: 'A team near Soho' };
const source = 'https://acme.example/locations';
const signal = new AbortController().signal;

const office = {
  name: 'Acme Soho',
  address: '10 Example Road, London W1F 8AA',
  evidence: 'Verified on the employer office directory; team placement is unconfirmed.',
  sourceUrl: source,
};

const openAiReply = (offices: unknown[], sources: string[] = [source]) => ({
  status: 'completed',
  output: [
    {
      type: 'web_search_call',
      status: 'completed',
      action: { type: 'search', sources: sources.map((url) => ({ type: 'url', url })) },
    },
    { type: 'message', content: [{ type: 'output_text', text: JSON.stringify({ offices }) }] },
  ],
});

const googleAnswer = 'Acme Soho at 10 Example Road. The vacancy does not specify an office.';
const googleSuggestions = '<a href="https://www.google.com/search?q=Acme">Acme</a>';
const googleAnnotation = { type: 'url_citation', url: source, title: 'Acme offices', start_index: 0, end_index: 29 };
const googleReply = {
  status: 'completed',
  steps: [
    { type: 'google_search_call', id: 'call1', arguments: { queries: ['Acme London'] } },
    { type: 'google_search_result', call_id: 'call1', result: [{ search_suggestions: googleSuggestions }] },
    { type: 'model_output', content: [{ type: 'text', text: googleAnswer, annotations: [googleAnnotation] }] },
  ],
};

const anthropicSearch = { type: 'web_search_tool_result', content: [{ type: 'web_search_result', url: source }] };
const anthropicCitation = { type: 'web_search_result_location', url: source };
const anthropicLine = { type: 'text', text: 'Soho | 10 Example Road | Verified open; team unconfirmed.', citations: [anthropicCitation] };
const anthropicReply = { stop_reason: 'end_turn', content: [anthropicSearch, anthropicLine] };

function makeOptions(
  reply: unknown,
  capture: (url: string, init: RequestInit, body: Record<string, unknown>) => void = () => {},
): ProviderRequestOptions {
  return {
    apiKey: 'test-only',
    query,
    signal,
    fetchImpl: async (input, init = {}) => {
      capture(String(input), init, JSON.parse(String(init.body)) as Record<string, unknown>);
      return Response.json(reply);
    },
  };
}

describe('publicSource and verification instructions', () => {
  it('accepts public HTTPS URLs, strips hashes, and rejects unsafe or local URLs', () => {
    expect(publicSource('https://acme.example/offices#london')).toBe('https://acme.example/offices');
    for (const invalid of [
      '',
      'javascript:alert(1)',
      'http://acme.example/offices',
      'https://127.0.0.1/',
      'https://192.168.0.1/office',
      'https://[::1]/office',
      'https://[2001:db8::1]/office',
      'https://localhost/admin',
      'https://localhost./admin',
      'https://acme.example./offices',
      'https://host.local/private',
      'https://host.internal/private',
      'https://acme.example:8443/offices',
      'https://person:secret@fake.example/',
    ]) {
      expect(publicSource(invalid)).toBeNull();
    }
  });

  it('instructs providers to gather candidate offices and verify them with follow-up searches', () => {
    expect(instructions).toMatch(/follow-up searches/i);
    expect(instructions).toMatch(/currently open/i);
    expect(instructions).toMatch(/relocated or closed/i);
    expect(instructions).toMatch(/registered office|mail drop/i);
    expect(instructions).toMatch(/cross-check/i);
  });
});

describe('searchWithOpenAI', () => {
  it('uses medium reasoning, up to 5 searches, strict schema, and cross-checks cited sources', async () => {
    let calls = 0;
    const result = await searchWithOpenAI(
      makeOptions(openAiReply([office, office, { ...office, address: '2 Fake St', sourceUrl: 'https://invented.example/' }]), (url, init, body) => {
        calls++;
        expect(url).toBe('https://api.openai.com/v1/responses');
        expect(init.method).toBe('POST');
        expect(init.redirect).toBe('error');
        expect(init.cache).toBe('no-store');
        expect((init.headers as Record<string, string>).Authorization).toBe('Bearer test-only');
        expect(body.model).toBe('gpt-5.4-mini');
        expect(body.store).toBe(false);
        expect(body.reasoning).toEqual({ effort: 'medium' });
        expect(body.tools).toEqual([{ type: 'web_search', search_context_size: 'medium' }]);
        expect(body.tool_choice).toBe('required');
        expect(body.include).toEqual(['web_search_call.action.sources']);
        expect(body.max_tool_calls).toBe(5);
        expect(body.max_output_tokens).toBe(3000);
        expect((body.text as { format: { strict: boolean; name: string } }).format.strict).toBe(true);
        expect((body.text as { format: { name: string } }).format.name).toBe('office_search');
        expect(JSON.parse(String(body.input))).toEqual(query);
      }),
    );

    expect(calls).toBe(1);
    expect(result).toEqual([office]);
  });

  it('accepts url_citation annotations after commentary and rejects unsafe or unverified sources', async () => {
    const annotatedReply = {
      status: 'completed',
      output: [
        { type: 'message', content: [{ type: 'output_text', text: 'Searching...' }] },
        { type: 'web_search_call', status: 'completed', action: { type: 'search' } },
        {
          type: 'message',
          content: [
            {
              type: 'output_text',
              text: JSON.stringify({ offices: [office] }),
              annotations: [{ type: 'url_citation', url: source }],
            },
          ],
        },
      ],
    };
    await expect(searchWithOpenAI(makeOptions(annotatedReply))).resolves.toEqual([office]);
    await expect(searchWithOpenAI(makeOptions(openAiReply([])))).resolves.toEqual([]);

    for (const invalid of [
      { status: 'incomplete', output: [] },
      openAiReply([{ ...office, address: '' }]),
      openAiReply([office], []),
      openAiReply([{ ...office, sourceUrl: 'https://127.0.0.1/' }], ['https://127.0.0.1/']),
    ]) {
      await expect(searchWithOpenAI(makeOptions(invalid))).rejects.toThrow();
    }
  });
});

describe('searchWithAnthropic', () => {
  it('sends direct browser header, thinking budget, and attaches split citations while ignoring thinking blocks', async () => {
    const content = [
      { type: 'thinking', thinking: 'Checking offices and verifying closures...' },
      { type: 'text', text: 'I will look up the company.' },
      anthropicSearch,
      { type: 'thinking', thinking: 'Cross-checking Soho address.' },
      { type: 'text', text: 'Office | 1 Road | No source.\nSoho | ' },
      { type: 'text', text: '10 Example Road', citations: [anthropicCitation] },
      { type: 'text', text: ' | Verified open; team unconfirmed.\n' },
      { ...anthropicLine, text: 'Other | 15 Road | Invented source.', citations: [{ ...anthropicCitation, url: 'https://invented.example/' }] },
    ];
    let calls = 0;
    const result = await searchWithAnthropic(
      makeOptions({ ...anthropicReply, content }, (url, init, body) => {
        calls++;
        const headers = init.headers as Record<string, string>;
        expect(url).toBe('https://api.anthropic.com/v1/messages');
        expect(init.method).toBe('POST');
        expect(headers['x-api-key']).toBe('test-only');
        expect(headers['anthropic-version']).toBe('2023-06-01');
        expect(headers['anthropic-dangerous-direct-browser-access']).toBe('true');
        expect(body.model).toBe('claude-haiku-5-5');
        expect(body.max_tokens).toBe(4096);
        expect(body.thinking).toEqual({ type: 'enabled', budget_tokens: 2048 });
        expect(body.tools).toEqual([{ type: 'web_search_20250305', name: 'web_search', max_uses: 5 }]);
        expect(body.messages).toEqual([{ role: 'user', content: JSON.stringify(query) }]);
      }),
    );

    expect(calls).toBe(1);
    expect(result).toEqual([{ name: 'Soho', address: '10 Example Road', evidence: 'Verified open; team unconfirmed.', sourceUrl: source }]);
  });

  it('accepts searched NONE and rejects unfinished turns, tool errors, uncited lines, and unsafe URLs', async () => {
    const none = { type: 'text', text: 'NONE' };
    await expect(searchWithAnthropic(makeOptions({ ...anthropicReply, content: [anthropicSearch, none] }))).resolves.toEqual([]);

    for (const badReply of [
      { ...anthropicReply, stop_reason: 'pause_turn' },
      { ...anthropicReply, content: [anthropicLine] },
      { ...anthropicReply, content: [{ ...anthropicSearch, content: { type: 'web_search_tool_result_error' } }, none] },
      { ...anthropicReply, content: [anthropicSearch, { ...anthropicLine, citations: [] }] },
      { ...anthropicReply, content: [anthropicSearch, { ...anthropicLine, text: 'https://unsourced.example/' }] },
    ]) {
      await expect(searchWithAnthropic(makeOptions(badReply))).rejects.toThrow();
    }

    for (const url of ['javascript:alert(1)', 'https://127.0.0.1/', 'https://[::1]/', 'https://login:password@fake.example/']) {
      const unsafeSearch = { ...anthropicSearch, content: [{ type: 'web_search_result', url }] };
      const unsafeLine = { ...anthropicLine, citations: [{ ...anthropicCitation, url }] };
      await expect(searchWithAnthropic(makeOptions({ ...anthropicReply, content: [unsafeSearch, unsafeLine] }))).rejects.toThrow();
    }
  });
});

describe('searchWithGemini', () => {
  it('uses medium thinking level and preserves answer, citations, and search suggestions', async () => {
    let calls = 0;
    const result = await searchWithGemini(
      makeOptions(googleReply, (url, init, body) => {
        calls++;
        const headers = init.headers as Record<string, string>;
        expect(url).toBe('https://generativelanguage.googleapis.com/v1beta/interactions');
        expect(init.method).toBe('POST');
        expect(headers['x-goog-api-key']).toBe('test-only');
        expect(headers['Api-Revision']).toBe('2026-05-20');
        expect(body.model).toBe('gemini-3.1-flash-lite');
        expect(body.store).toBe(false);
        expect(body.tools).toEqual([{ type: 'google_search' }]);
        expect(body.generation_config).toEqual({ max_output_tokens: 3000, thinking_level: 'medium' });
        expect(JSON.parse(String(body.input))).toEqual(query);
      }),
    );

    expect(calls).toBe(1);
    expect(result).toEqual({
      text: googleAnswer,
      citations: [{ title: 'Acme offices', url: source }],
      suggestions: googleSuggestions,
    });
  });

  it('rejects incomplete responses, missing suggestions, uncited answers, and unsafe URLs', async () => {
    const [call, results, output] = googleReply.steps;
    for (const badReply of [
      { ...googleReply, status: 'failed' },
      { ...googleReply, steps: [call, output] },
      { ...googleReply, steps: [call, results, { type: 'model_output', content: [{ type: 'text', text: source }] }] },
    ]) {
      await expect(searchWithGemini(makeOptions(badReply))).rejects.toThrow();
    }

    for (const url of ['javascript:alert(1)', 'https://127.0.0.1/', 'https://[::1]/', 'https://login:password@fake.example/']) {
      const tampered = structuredClone(googleReply);
      const last = tampered.steps[tampered.steps.length - 1] as { content: Array<{ annotations: Array<{ url: string }> }> };
      last.content[0]!.annotations[0]!.url = url;
      await expect(searchWithGemini(makeOptions(tampered))).rejects.toThrow();
    }
  });
});

describe('upstream error handling across all providers', () => {
  it('propagates only HTTP status without leaking response body or retrying', async () => {
    for (const adapter of [searchWithOpenAI, searchWithAnthropic, searchWithGemini]) {
      let calls = 0;
      const options: ProviderRequestOptions = {
        apiKey: 'secret-key',
        query,
        signal,
        fetchImpl: async () => {
          calls++;
          return new Response('private upstream error with secret-key', { status: 429 });
        },
      };
      let caught: unknown;
      try {
        await adapter(options);
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(ResearchHttpError);
      expect((caught as ResearchHttpError).status).toBe(429);
      expect((caught as ResearchHttpError).message).not.toMatch(/private|secret-key/);
      expect(calls).toBe(1);
    }
  });
});
