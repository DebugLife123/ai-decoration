import { Agent } from 'undici';

// Scope pooling to AI traffic; database and authentication requests keep their own transport.
export const aiDispatcher = new Agent({
  connect: { timeout: 30_000 },
  connections: 8,
  pipelining: 1,
  keepAliveTimeout: 30_000,
  keepAliveMaxTimeout: 60_000,
});

// Undici's default five-minute inactivity timers must not truncate a bird request.
// The caller's AbortController enforces its bounded end-to-end budget instead.
const birdDispatcher = new Agent({ connect: { timeout: 30_000 }, connections: 8, pipelining: 1, headersTimeout: 0, bodyTimeout: 0 });

export function fetchAiUpstream(url: string, init: RequestInit, bird = false): Promise<Response> {
  const options: RequestInit & { dispatcher: Agent } = { ...init, dispatcher: bird ? birdDispatcher : aiDispatcher };
  return fetch(url, options);
}
