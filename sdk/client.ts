export interface ClientOptions {
  tetherUrl: string;
  appId: string;
  apiKey: string;
  redirectUri?: string;
}

export class TetherError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(`Tether returned ${status} ${code}`);
  }
}

export function createClient(options: ClientOptions) {
  const authorization = `Bearer ${options.apiKey}`;

  async function send<T>(path: string, init: RequestInit): Promise<T> {
    const res = await fetch(options.tetherUrl + path, {
      ...init,
      redirect: 'error',
    });
    const body = (await res.json()) as T & { error?: string };
    if (!res.ok) throw new TetherError(res.status, body.error ?? 'UNKNOWN');
    return body;
  }

  return {
    authorizeUrl(scopes: string[], state: string): string {
      if (!options.redirectUri)
        throw new Error('Legacy authorizeUrl requires a redirectUri');
      const query = new URLSearchParams({
        app: options.appId,
        redirect_uri: options.redirectUri,
        scope: scopes.join(' '),
        state,
      });
      return `${options.tetherUrl}/authorize?${query}`;
    },

    connections: (after = 0) =>
      send<{
        codes: { id: number; code: string }[];
        next: number;
        more: boolean;
      }>('/connections', {
        method: 'POST',
        headers: { authorization, 'content-type': 'application/json' },
        body: JSON.stringify({ after }),
      }),
    status: (token: string) =>
      send<{ netId: string; scopes: string[] }>('/connection', {
        method: 'POST',
        headers: { authorization, 'tether-user-token': token },
      }),
    redeem: (code: string) =>
      send<{ token: string; netId: string; scope: string }>('/token', {
        method: 'POST',
        headers: { authorization, 'content-type': 'application/json' },
        body: JSON.stringify({ code }),
      }),

    get: <T>(
      name: string,
      token = '',
      params: { [name: string]: string } = {},
    ) =>
      send<T>(`/v1/${name}?${new URLSearchParams(params)}`, {
        headers: { authorization, 'tether-user-token': token },
      }),
  };
}
