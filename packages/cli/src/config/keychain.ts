import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const service = 'bb-cli:bitbucket.org';

export type TokenStorage = 'keychain' | 'plaintext';

export async function saveToken(account: string, token: string): Promise<TokenStorage> {
  if (process.platform === 'darwin') {
    await saveMacOSKeychain(account, token);
    return 'keychain';
  }
  throw new Error(`Secure token storage is not implemented for ${process.platform}.`);
}

export async function loadToken(account: string): Promise<string | undefined> {
  if (process.platform === 'darwin') {
    return loadMacOSKeychain(account);
  }
  return undefined;
}

export async function deleteToken(account: string): Promise<void> {
  if (process.platform === 'darwin') {
    await deleteMacOSKeychain(account);
  }
}

export function tokenStorageLabel(storage?: TokenStorage): string {
  if (storage === 'keychain') {
    return process.platform === 'darwin' ? 'macOS Keychain' : 'OS credential store';
  }
  if (storage === 'plaintext') return 'plain text config file';
  return 'unknown';
}

async function saveMacOSKeychain(account: string, token: string): Promise<void> {
  await execFileAsync('security', [
    'add-generic-password',
    '-a', account,
    '-s', service,
    '-w', token,
    '-U',
  ]);
}

async function loadMacOSKeychain(account: string): Promise<string | undefined> {
  try {
    const { stdout } = await execFileAsync('security', [
      'find-generic-password',
      '-a', account,
      '-s', service,
      '-w',
    ]);
    return stdout.trim();
  } catch {
    return undefined;
  }
}

async function deleteMacOSKeychain(account: string): Promise<void> {
  try {
    await execFileAsync('security', [
      'delete-generic-password',
      '-a', account,
      '-s', service,
    ]);
  } catch {
    // Already absent.
  }
}
