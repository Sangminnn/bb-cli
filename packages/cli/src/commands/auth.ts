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
        console.log(tokenGuide());
        console.log('');
        if (options.open === false) {
          console.log(TOKEN_SETTINGS_URL);
        } else {
          console.log('Opening the API token page in your browser.');
          openUrl(TOKEN_SETTINGS_URL);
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

  auth.command('guide')
    .description('Show how to create the Bitbucket API token this CLI needs')
    .option('--agent', 'Print a prompt for a browser automation agent instead of steps for a person')
    .action((options: { agent?: boolean }) => {
      console.log(options.agent ? tokenAgentPrompt() : `${tokenGuide()}\n\n${tokenStorageGuide()}`);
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

const TOKEN_SETTINGS_URL = 'https://id.atlassian.com/manage-profile/security/api-tokens';

const TOKEN_SCOPES = [
  { scope: 'read:user:bitbucket', usedFor: 'checking the login (bb auth login)' },
  { scope: 'read:repository:bitbucket', usedFor: 'reading repositories (bb repo view)' },
  { scope: 'write:repository:bitbucket', usedFor: 'uploading images (bb pr attach)' },
  { scope: 'read:pullrequest:bitbucket', usedFor: 'reading pull requests and default reviewers' },
  { scope: 'write:pullrequest:bitbucket', usedFor: 'creating and merging pull requests' },
  { scope: 'read:workspace:bitbucket', usedFor: 'finding reviewers by name (bb pr create --reviewer)' },
];

function tokenGuide(): string {
  const scopeLines = TOKEN_SCOPES.map(({ scope, usedFor }) => `     - ${scope}: ${usedFor}`);
  return [
    'Create a Bitbucket API token:',
    `  1. Open ${TOKEN_SETTINGS_URL}`,
    '  2. Select "Create API token with scopes".',
    '  3. Enter a name (for example "bb-cli") and an expiry date, then select "Next".',
    '  4. Select "Bitbucket" as the app, then select "Next".',
    '  5. Select these scopes, then select "Next":',
    ...scopeLines,
    '  6. Select "Create token" and copy the token. It is shown only once.',
    '',
    'An agent with a browser can do steps 1-6 for you: run `bb auth guide --agent` and give it the output.',
  ].join('\n');
}

function tokenStorageGuide(): string {
  return [
    'Then save the token one of two ways:',
    '',
    '  A. Login (recommended): the token goes to the OS credential store.',
    '       bb auth login --with-token',
    '',
    '  B. Shell profile: for terminals or scripts where a login prompt cannot run.',
    '     Add these lines to ~/.zshrc, then open a new terminal:',
    "       export BITBUCKET_USERNAME='your Atlassian account email'",
    "       export BITBUCKET_TOKEN='the token'",
    '     The token is stored as plain text, and these variables override a saved login.',
    '',
    'Check either way with `bb auth status`.',
  ].join('\n');
}

function tokenAgentPrompt(): string {
  const scopeLines = TOKEN_SCOPES.map(({ scope }) => `   - ${scope}`);
  return [
    'Create a Bitbucket API token for me in the browser. I am already signed in to Atlassian.',
    '',
    `1. Open ${TOKEN_SETTINGS_URL}`,
    '2. Select "Create API token with scopes".',
    '3. Name it "bb-cli", set the expiry date to the latest date the form allows, and select "Next".',
    '4. Select "Bitbucket" as the app and select "Next".',
    '5. Select exactly these scopes and no others, then select "Next":',
    ...scopeLines,
    '6. On the review page, check that the name and the scopes match the list above, then select "Create token".',
    '7. Stop on the page that shows the new token and tell me it is ready.',
    '',
    'Rules:',
    '- Do not read, copy, print, or store the token value. I will copy it from the page myself.',
    '- If a sign-in, password, or two-step verification screen appears, stop and hand it to me.',
    '- If a scope in the list is missing from the page, stop and tell me which one. Do not pick a substitute.',
    '- Do not change or revoke any existing token.',
    '',
    'After you stop, I will save the token myself (`bb auth guide` shows how).',
  ].join('\n');
}

function openUrl(url: string): void {
  const command = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'cmd' : 'xdg-open';
  const args = process.platform === 'win32' ? ['/c', 'start', '', url] : [url];
  const child = spawn(command, args, { detached: true, stdio: 'ignore' });
  child.unref();
}
