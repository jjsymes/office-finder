import { beginResearch, checkResearch } from '../../src/popup/research';

describe('popup research messaging', () => {
  afterEach(() => {
    delete (globalThis as unknown as { chrome?: unknown }).chrome;
  });

  function mockSendMessage(impl: jest.Mock) {
    (globalThis as unknown as { chrome: { runtime: { sendMessage: jest.Mock } } }).chrome = {
      runtime: { sendMessage: impl },
    };
  }

  it('starts research and polls status through chrome.runtime.sendMessage', async () => {
    const sendMessage = jest
      .fn()
      .mockResolvedValueOnce({ status: 'pending', id: 'job-1' })
      .mockResolvedValueOnce({ status: 'pending' })
      .mockResolvedValueOnce({
        status: 'complete',
        answer: {
          kind: 'offices',
          offices: [
            {
              name: 'Acme London',
              address: '10 Example Road, London',
              evidence: 'Verified open.',
              sourceUrl: 'https://acme.example/offices',
            },
          ],
        },
      });
    mockSendMessage(sendMessage);

    const query = { company: 'Acme', location: 'London', provider: 'openai' as const, clue: '' };
    await expect(beginResearch(query, 'req-1')).resolves.toBe('job-1');
    expect(sendMessage).toHaveBeenCalledWith({ type: 'research:start', query, requestId: 'req-1' });

    await expect(checkResearch('job-1')).resolves.toBeNull();
    await expect(checkResearch('job-1')).resolves.toEqual({
      kind: 'offices',
      offices: [
        {
          name: 'Acme London',
          address: '10 Example Road, London',
          evidence: 'Verified open.',
          sourceUrl: 'https://acme.example/offices',
        },
      ],
    });
  });

  it('surfaces worker errors and rejects invalid source URLs', async () => {
    const sendMessage = jest
      .fn()
      .mockResolvedValueOnce({ status: 'error', message: 'Add your OpenAI API key in Settings to use AI research.' })
      .mockResolvedValueOnce({
        status: 'complete',
        answer: {
          kind: 'offices',
          offices: [
            {
              name: 'Acme',
              address: '10 Road',
              evidence: 'Evidence.',
              sourceUrl: 'https://127.0.0.1/bad',
            },
          ],
        },
      });
    mockSendMessage(sendMessage);

    await expect(
      beginResearch({ company: 'Acme', location: 'London', provider: 'openai', clue: '' }, 'req-1'),
    ).rejects.toThrow('Add your OpenAI API key in Settings to use AI research.');
    await expect(checkResearch('job-1')).rejects.toThrow('invalid source URL');
  });
});
