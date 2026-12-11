# bb-bitbucket-cli

A GitHub CLI-inspired command line interface for Bitbucket Cloud.

## Status

MVP scaffold. Initial focus:

- `bb auth login|status|logout`
- `bb api`
- `bb repo view|clone`
- `bb pr list|view|create|checkout|merge`

## Development

```bash
npm install
npm run build
npm run dev -- --help
```

## Authentication

By default, `bb auth login` opens Bitbucket's API token page in your browser, verifies the pasted token with `/user`, and stores it in the OS credential store when available:

```bash
bb auth login
```

For headless usage or an existing token:

```bash
bb auth login --with-token
```

Custom OAuth consumer auth is available for advanced use:

```bash
BITBUCKET_OAUTH_CLIENT_ID=consumer-key \
BITBUCKET_OAUTH_CLIENT_SECRET=consumer-secret \
bb auth login --oauth
```

Credential metadata is stored at `~/.config/bb-cli/config.json` unless `BB_CONFIG_HOME` is set.

You can also use environment variables for non-interactive usage:

```bash
BITBUCKET_USERNAME=you BITBUCKET_APP_PASSWORD=token bb pr list --repo workspace/repo
```
