import { createServer, ServerResponse } from 'node:http';
import { AddressInfo } from 'node:net';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { CliError, isRecord } from './errors.js';
import { OAuthCredentials } from './types.js';

export type BrowserOAuthOptions = {
  clientId: string;
  clientSecret: string;
  scopes: string[];
  openBrowser?: boolean;
};

const authorizeUrl = 'https://bitbucket.org/site/oauth2/authorize';
const tokenUrl = 'https://bitbucket.org/site/oauth2/access_token';

export async function loginWithBrowserOAuth(options: BrowserOAuthOptions): Promise<OAuthCredentials> {
  const state = randomBytes(24).toString('hex');
  const callback = await waitForCallback(state);

  try {
    const url = new URL(authorizeUrl);
    url.searchParams.set('client_id', options.clientId);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('redirect_uri', callback.redirectUri);
    if (options.scopes.length > 0) {
      url.searchParams.set('scope', options.scopes.join(' '));
    }
    url.searchParams.set('state', state);

    console.log(`Opening ${url.toString()}`);
    if (options.openBrowser !== false) {
      openUrl(url.toString());
    }
    console.log('Waiting for Bitbucket authorization callback...');

    const code = await callback.code;
    return exchangeAuthorizationCode({
      clientId: options.clientId,
      clientSecret: options.clientSecret,
      code,
      redirectUri: callback.redirectUri,
      scopes: options.scopes,
    });
  } finally {
    await callback.close();
  }
}

export async function refreshOAuthCredentials(credentials: OAuthCredentials): Promise<OAuthCredentials> {
  const payload = await requestToken(credentials.clientId, credentials.clientSecret, {
    grant_type: 'refresh_token',
    refresh_token: credentials.refreshToken,
  });

  return {
    ...credentials,
    accessToken: payload.access_token,
    refreshToken: payload.refresh_token ?? credentials.refreshToken,
    expiresAt: Date.now() + payload.expires_in * 1000,
  };
}

async function exchangeAuthorizationCode(options: {
  clientId: string;
  clientSecret: string;
  code: string;
  redirectUri: string;
  scopes: string[];
}): Promise<OAuthCredentials> {
  const payload = await requestToken(options.clientId, options.clientSecret, {
    grant_type: 'authorization_code',
    code: options.code,
    redirect_uri: options.redirectUri,
  });

  return {
    type: 'oauth',
    accessToken: payload.access_token,
    refreshToken: payload.refresh_token,
    expiresAt: Date.now() + payload.expires_in * 1000,
    clientId: options.clientId,
    clientSecret: options.clientSecret,
    scopes: options.scopes,
  };
}

async function requestToken(
  clientId: string,
  clientSecret: string,
  fields: Record<string, string>,
): Promise<{ access_token: string; refresh_token: string; expires_in: number }> {
  const response = await fetch(tokenUrl, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`,
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
    },
    body: new URLSearchParams(fields),
  });

  const text = await response.text();
  const payload = parseMaybeJson(text);
  if (!response.ok) {
    throw new CliError(`Bitbucket OAuth error: ${extractErrorMessage(payload) ?? `${response.status} ${response.statusText}`}`);
  }
  if (!isRecord(payload) || typeof payload.access_token !== 'string' || typeof payload.refresh_token !== 'string') {
    throw new CliError('Bitbucket OAuth response did not include access and refresh tokens.');
  }

  return {
    access_token: payload.access_token,
    refresh_token: payload.refresh_token,
    expires_in: typeof payload.expires_in === 'number' ? payload.expires_in : 3600,
  };
}

function waitForCallback(expectedState: string): Promise<{
  redirectUri: string;
  code: Promise<string>;
  close: () => Promise<void>;
}> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let resolveCode: (code: string) => void;
    let rejectCode: (error: Error) => void;
    const code = new Promise<string>((resolveInner, rejectInner) => {
      resolveCode = resolveInner;
      rejectCode = rejectInner;
    });

    const server = createServer((request, response) => {
      const requestUrl = new URL(request.url ?? '/', 'http://127.0.0.1');
      if (requestUrl.pathname !== '/callback') {
        respond(response, 404, 'Not found.');
        return;
      }

      const error = requestUrl.searchParams.get('error');
      if (error) {
        respond(response, 400, 'Bitbucket authorization failed. You can close this tab.');
        rejectCode(new CliError(`Bitbucket OAuth error: ${error}`));
        return;
      }

      const state = requestUrl.searchParams.get('state');
      if (state !== expectedState) {
        respond(response, 400, 'Invalid OAuth state. You can close this tab.');
        rejectCode(new CliError('Bitbucket OAuth callback state did not match.'));
        return;
      }

      const authorizationCode = requestUrl.searchParams.get('code');
      if (!authorizationCode) {
        respond(response, 400, 'Missing OAuth code. You can close this tab.');
        rejectCode(new CliError('Bitbucket OAuth callback did not include a code.'));
        return;
      }

      respond(response, 200, 'Bitbucket authentication complete. You can close this tab.');
      resolveCode(authorizationCode);
    });

    server.once('error', (error) => {
      if (!settled) reject(error);
      else rejectCode(error as Error);
    });

    server.listen(0, '127.0.0.1', () => {
      settled = true;
      const address = server.address() as AddressInfo;
      resolve({
        redirectUri: `http://127.0.0.1:${address.port}/callback`,
        code,
        close: () => new Promise((closeResolve, closeReject) => {
          server.close((error) => error ? closeReject(error) : closeResolve());
        }),
      });
    });
  });
}

function respond(response: ServerResponse, status: number, message: string): void {
  response.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' });
  response.end(`${message}\n`);
}

function openUrl(url: string): void {
  const command = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'cmd' : 'xdg-open';
  const args = process.platform === 'win32' ? ['/c', 'start', '', url] : [url];
  const child = spawn(command, args, { detached: true, stdio: 'ignore' });
  child.unref();
}

function parseMaybeJson(text: string): unknown {
  if (!text.trim()) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function extractErrorMessage(payload: unknown): string | undefined {
  if (!isRecord(payload)) return undefined;
  const error = payload.error;
  if (typeof error === 'string') return error;
  if (isRecord(error) && typeof error.message === 'string') return error.message;
  const description = payload.error_description;
  if (typeof description === 'string') return description;
  const message = payload.message;
  return typeof message === 'string' ? message : undefined;
}
