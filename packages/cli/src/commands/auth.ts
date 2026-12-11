import { spawn } from 'node:child_process';
import { Command } from 'commander';
import { BitbucketClient } from '../bitbucket/client.js';
import { configPath, hasCredentials, loadCredentials, removeConfig, saveBasicCredentials, saveCredentials, tokenStorage } from '../config/credentials.js';
import { tokenStorageLabel } from '../config/keychain.js';
import { prompt } from '../prompt.js';
import { loginWithBrowserOAuth } from '../oauth.js';

export function registerAuth(program: Command): void {
  const auth = program.command('auth').description('Authenticate with Bitbucket Cloud');

  auth.command('login')
    .description('Authenticate with Bitbucket Cloud')
    .option('-u, --username <username>', 'Bitbucket email/username for API token auth')
    .option('-p, --password <password>', 'Bitbucket API token')
    .option('--with-token', 'Read/prompt for an existing API token without opening the browser')
    .option('--insecure-storage', 'Store the API token in the config file instead of the OS credential store')
    .option('--oauth', 'Use custom Bitbucket OAuth consumer credentials instead of API token auth')
    .option('--client-id <clientId>', 'Bitbucket OAuth consumer key. Defaults to BITBUCKET_OAUTH_CLIENT_ID')
    .option('--client-secret <clientSecret>', 'Bitbucket OAuth consumer secret. Defaults to BITBUCKET_OAUTH_CLIENT_SECRET')
    .option('--scope <scope>', 'Space-separated OAuth scopes', 'account repository pullrequest pullrequest:write')
    .option('--no-open', 'Print the browser URL without opening it')
    .action(async (options: {
      username?: string;
      password?: string;
      withToken?: boolean;
      insecureStorage?: boolean;
      oauth?: boolean;
      clientId?: string;
      clientSecret?: string;
      scope: string;
      open?: boolean;
    }) => {
      if (options.oauth) {
        const clientId = options.clientId ?? process.env.BITBUCKET_OAUTH_CLIENT_ID ?? await prompt('Bitbucket OAuth consumer key');
        const clientSecret = options.clientSecret ?? process.env.BITBUCKET_OAUTH_CLIENT_SECRET ?? await prompt('Bitbucket OAuth consumer secret', { silent: true });
        const scopes = options.scope.split(/\s+/).filter(Boolean);
        const credentials = await loginWithBrowserOAuth({ clientId, clientSecret, scopes, openBrowser: options.open });
        await saveCredentials(credentials);
        console.log(`Logged in with Bitbucket OAuth. Credentials stored at ${configPath()}.`);
        return;
      }

      if (!options.withToken) {
        console.log('Open Bitbucket API token settings, create a token with the repository and pull request scopes needed by this CLI, then paste it here.');
        const tokenUrl = 'https://id.atlassian.com/manage-profile/security/api-tokens';
        if (options.open === false) {
          console.log(tokenUrl);
        } else {
          console.log('Opening Bitbucket API token settings in your browser.');
          openUrl(tokenUrl);
        }
      }

      const username = options.username ?? await prompt('Bitbucket email or username');
      const appPassword = options.password ?? await prompt('Bitbucket API token', { silent: true });
      const credentials = { type: 'basic' as const, username, appPassword };
      await new BitbucketClient(credentials).request('/user');

      let storage = await saveBasicCredentials(username, appPassword, { insecureStorage: options.insecureStorage });
      console.log(`Logged in as ${username}.`);
      console.log(`Token storage: ${tokenStorageLabel(storage)}.`);
      if (storage === 'plaintext') {
        console.log(`Warning: token stored in plain text at ${configPath()}.`);
      }
    });

  auth.command('status')
    .description('Show authentication status')
    .action(async () => {
      const ok = await hasCredentials();
      if (ok) {
        const credentials = await loadCredentials();
        const method = credentials.type === 'oauth' ? 'OAuth' : 'API token/basic auth';
        const storage = await tokenStorage();
        console.log(`Logged in to Bitbucket Cloud using ${method}.`);
        console.log(`Token storage: ${storage === 'env' ? 'environment variables' : tokenStorageLabel(storage)}.`);
      } else {
        console.log('Not logged in. Run `bb auth login`.');
        process.exitCode = 1;
      }
    });

  auth.command('logout')
    .description('Remove stored credentials')
    .action(async () => {
      await removeConfig();
      console.log('Logged out.');
    });
}

function openUrl(url: string): void {
  const command = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'cmd' : 'xdg-open';
  const args = process.platform === 'win32' ? ['/c', 'start', '', url] : [url];
  const child = spawn(command, args, { detached: true, stdio: 'ignore' });
  child.unref();
}
