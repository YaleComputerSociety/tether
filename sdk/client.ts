export interface ClientOptions {
  tetherUrl: string;
  appId: string;
  apiKey: string;
  redirectUri: string;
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
    const res = await fetch(options.tetherUrl + path, init);
    const body = (await res.json()) as T & { error?: string };
    if (!res.ok) throw new TetherError(res.status, body.error ?? 'UNKNOWN');
    return body;
  }

  return {
    authorizeUrl(scopes: string[], state: string): string {
      const query = new URLSearchParams({
        app: options.appId,
        redirect_uri: options.redirectUri,
        scope: scopes.join(' '),
        state,
      });
      return `${options.tetherUrl}/authorize?${query}`;
    },

    redeem: (code: string) =>
      send<{ token: string; netId: string; scope: string }>('/token', {
        method: 'POST',
        headers: { authorization },
        body: JSON.stringify({ code }),
      }),

    get: <T>(
      name: string,
      token: string,
      params: { [name: string]: string } = {},
    ) =>
      send<T>(`/v1/${name}?${new URLSearchParams(params)}`, {
        headers: { authorization, 'tether-user-token': token },
      }),
  };
}
