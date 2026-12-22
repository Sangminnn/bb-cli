import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';
import { BasicCredentials, Credentials, OAuthCredentials, StoredAuth, StoredConfig } from '../types.js';
import { CliError, NotAuthenticatedError, isRecord } from '../errors.js';
import { refreshOAuthCredentials } from '../oauth.js';
import { deleteToken, loadToken, saveToken, TokenStorage } from './keychain.js';

export function configPath(): string {
  const base = process.env.BB_CONFIG_HOME ?? join(homedir(), '.config', 'bb-cli');
  return join(base, 'config.json');
}

export async function readConfig(): Promise<StoredConfig> {
  try {
    const raw = await readFile(configPath(), 'utf8');
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return {};
    return parsed as StoredConfig;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw error;
  }
}

export async function writeConfig(config: StoredConfig): Promise<void> {
  const path = configPath();
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await writeFile(path, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
}

export async function removeConfig(): Promise<void> {
  const config = await readConfig();
  if (isStoredAuth(config.auth) && config.auth.storage === 'keychain') {
    await deleteToken(config.auth.username);
  }
  await rm(configPath(), { force: true });
}

export async function saveCredentials(credentials: Credentials): Promise<void> {
  const existing = await readConfig();
  await writeConfig({ ...existing, credentials });
}

export async function saveBasicCredentials(username: string, token: string, options: { insecureStorage?: boolean } = {}): Promise<TokenStorage> {
  const existing = await readConfig();
  if (!options.insecureStorage) {
    const storage = await saveToken(username, token);
    await writeConfig({ ...existing, credentials: undefined, auth: { type: 'basic', username, storage } });
    return storage;
  }

  await writeConfig({ ...existing, credentials: undefined, auth: { type: 'basic', username, storage: 'plaintext', token } });
  return 'plaintext';
}

export async function tokenStorage(): Promise<TokenStorage | 'env' | undefined> {
  const envUsername = process.env.BITBUCKET_USERNAME;
  const envPassword = process.env.BITBUCKET_APP_PASSWORD ?? process.env.BITBUCKET_TOKEN;
  if (envUsername && envPassword) return 'env';

  const config = await readConfig();
  if (isStoredAuth(config.auth)) return config.auth.storage;
  const legacy = config.credentials;
  if (isBasicCredentials(legacy)) return legacy.storage ?? 'plaintext';
  if (isOAuthCredentials(legacy)) return 'plaintext';
  return undefined;
}

export async function loadCredentials(): Promise<Credentials> {
  const envUsername = process.env.BITBUCKET_USERNAME;
  const envPassword = process.env.BITBUCKET_APP_PASSWORD ?? process.env.BITBUCKET_TOKEN;
  if (envUsername && envPassword) {
    return { type: 'basic', username: envUsername, appPassword: envPassword, storage: 'env' };
  }

  const config = await readConfig();
  if (isStoredAuth(config.auth)) {
    if (config.auth.storage === 'keychain') {
      const token = await loadToken(config.auth.username);
      if (!token) throw new CliError('Stored Bitbucket token was not found in the OS credential store. Run `bb auth login`.');
      return { type: 'basic', username: config.auth.username, appPassword: token, storage: 'keychain' };
    }
    if (typeof config.auth.token === 'string') {
      return { type: 'basic', username: config.auth.username, appPassword: config.auth.token, storage: 'plaintext' };
    }
  }

  const credentials = config.credentials;
  if (isBasicCredentials(credentials)) {
    return credentials;
  }
  if (isOAuthCredentials(credentials)) {
    if (credentials.expiresAt > Date.now() + 60_000) {
      return credentials;
    }

    const refreshed = await refreshOAuthCredentials(credentials);
    await saveCredentials(refreshed);
    return refreshed;
  }

  throw new NotAuthenticatedError('Not authenticated. Run `bb auth login` or set BITBUCKET_USERNAME and BITBUCKET_APP_PASSWORD.');
}

export async function hasCredentials(): Promise<boolean> {
  try {
    await loadCredentials();
    return true;
  } catch {
    return false;
  }
}

function isBasicCredentials(value: unknown): value is BasicCredentials {
  return isRecord(value) && typeof value.username === 'string' && typeof value.appPassword === 'string';
}

function isStoredAuth(value: unknown): value is StoredAuth {
  return isRecord(value)
    && value.type === 'basic'
    && typeof value.username === 'string'
    && (value.storage === 'keychain' || value.storage === 'plaintext');
}

function isOAuthCredentials(value: unknown): value is OAuthCredentials {
  return isRecord(value)
    && value.type === 'oauth'
    && typeof value.accessToken === 'string'
    && typeof value.refreshToken === 'string'
    && typeof value.expiresAt === 'number'
    && typeof value.clientId === 'string'
    && typeof value.clientSecret === 'string';
}
