export class ResearchHttpError extends Error {
  readonly status: number;

  constructor(status: number) {
    super('Research request failed.');
    this.status = status;
  }
}

export async function postJson(
  fetchImpl: typeof fetch,
  url: string,
  headers: Record<string, string>,
  body: unknown,
  signal: AbortSignal,
): Promise<unknown> {
  const response = await fetchImpl(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
    redirect: 'error',
    cache: 'no-store',
    signal,
  });
  if (!response.ok) throw new ResearchHttpError(response.status);
  return response.json();
}
