import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer, IncomingMessage, Server, ServerResponse } from 'node:http';
import test from 'node:test';

test('bb pr create adds default reviewers except the current user', async () => {
  const server = await startMockBitbucketServer();
  try {
    const result = await runBb([
      'pr',
      'create',
      '--repo',
      'workspace/repo',
      '--title',
      'Add default reviewers',
      '--body',
      'Description',
      '--head',
      'feature/reviewers',
      '--base',
      'staging',
      '--default-reviewers',
      '--json',
    ], server.env);

    assert.equal(result.code, 0, result.stderr);
    assert.deepEqual(server.createdPullRequest?.reviewers, [
      { uuid: '{reviewer-uuid}' },
    ]);
    assert.deepEqual(server.requests.map((request) => request.path).sort(), [
      '/2.0/repositories/workspace/repo/default-reviewers',
      '/2.0/repositories/workspace/repo/pullrequests',
      '/2.0/user',
    ].sort());
  } finally {
    await server.close();
  }
});

test('bb pr create does not request or send default reviewers without the flag', async () => {
  const server = await startMockBitbucketServer();
  try {
    const result = await runBb([
      'pr',
      'create',
      '--repo',
      'workspace/repo',
      '--title',
      'Create without reviewers',
      '--body',
      'Description',
      '--head',
      'feature/no-reviewers',
      '--base',
      'staging',
      '--json',
    ], server.env);

    assert.equal(result.code, 0, result.stderr);
    assert.equal(server.createdPullRequest?.reviewers, undefined);
    assert.deepEqual(server.requests.map((request) => request.path), [
      '/2.0/repositories/workspace/repo/pullrequests',
    ]);
  } finally {
    await server.close();
  }
});

test('bb pr create adds reviewers found by name across member pages', async () => {
  const server = await startMockBitbucketServer();
  try {
    const result = await runBb([
      'pr', 'create', '--repo', 'workspace/repo', '--title', 'Named reviewer', '--body', 'Description',
      '--head', 'feature/named', '--base', 'staging', '--reviewer', 'dominic', '--json',
    ], server.env);

    assert.equal(result.code, 0, result.stderr);
    assert.deepEqual(server.createdPullRequest?.reviewers, [{ uuid: '{dominic-uuid}' }]);
  } finally {
    await server.close();
  }
});

test('bb pr create passes a {uuid} reviewer through without looking up members', async () => {
  const server = await startMockBitbucketServer();
  try {
    const result = await runBb([
      'pr', 'create', '--repo', 'workspace/repo', '--title', 'Uuid reviewer', '--body', 'Description',
      '--head', 'feature/uuid', '--base', 'staging', '--reviewer', '{abc-123}', '--json',
    ], server.env);

    assert.equal(result.code, 0, result.stderr);
    assert.deepEqual(server.createdPullRequest?.reviewers, [{ uuid: '{abc-123}' }]);
    assert.deepEqual(server.requests.map((request) => request.path), ['/2.0/repositories/workspace/repo/pullrequests']);
  } finally {
    await server.close();
  }
});

test('bb pr create stops when a reviewer name matches nobody or several members', async () => {
  const server = await startMockBitbucketServer();
  try {
    const none = await runBb([
      'pr', 'create', '--repo', 'workspace/repo', '--title', 'x', '--body', 'x',
      '--head', 'feature/x', '--base', 'staging', '--reviewer', 'nobody', '--json',
    ], server.env);
    assert.notEqual(none.code, 0);
    assert.match(none.stderr, /No workspace member matches reviewer "nobody"/);

    const several = await runBb([
      'pr', 'create', '--repo', 'workspace/repo', '--title', 'x', '--body', 'x',
      '--head', 'feature/x', '--base', 'staging', '--reviewer', 'jo', '--json',
    ], server.env);
    assert.notEqual(several.code, 0);
    assert.match(several.stderr, /matches several members/);
    assert.equal(server.createdPullRequest, undefined);
  } finally {
    await server.close();
  }
});

type RequestRecord = {
  method?: string;
  path: string;
  body?: unknown;
};

type MockServer = {
  env: Record<string, string>;
  requests: RequestRecord[];
  createdPullRequest?: Record<string, unknown>;
  close: () => Promise<void>;
};

async function startMockBitbucketServer(): Promise<MockServer> {
  const requests: RequestRecord[] = [];
  let createdPullRequest: Record<string, unknown> | undefined;
  const server = createServer((request, response) => {
    void handleRequest(request, response);
  });

  await listen(server);
  const address = server.address();
  assert(address && typeof address === 'object');

  async function handleRequest(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const path = new URL(request.url ?? '/', 'http://localhost').pathname;
    const bodyText = await readBody(request);
    const body = bodyText ? JSON.parse(bodyText) as unknown : undefined;
    requests.push({ method: request.method, path, body });

    if (request.method === 'GET' && path === '/2.0/user') {
      respondJson(response, {
        account_id: 'current-account-id',
        uuid: '{current-user-uuid}',
        display_name: 'Dylan(박상민)',
      });
      return;
    }

    if (request.method === 'GET' && path === '/2.0/repositories/workspace/repo/default-reviewers') {
      respondJson(response, {
        values: [
          {
            account_id: 'current-account-id',
            uuid: '{current-user-uuid}',
            display_name: 'Dylan(박상민)',
          },
          {
            account_id: 'reviewer-account-id',
            uuid: '{reviewer-uuid}',
            display_name: 'Reviewer',
          },
        ],
      });
      return;
    }

    if (request.method === 'GET' && path === '/2.0/workspaces/workspace/members') {
      const isSecondPage = new URL(request.url ?? '/', 'http://localhost').searchParams.get('page') === '2';
      const member = (displayName: string, uuid: string) => ({ user: { display_name: displayName, uuid } });
      respondJson(response, isSecondPage
        ? { values: [member('Dominic (이동환)', '{dominic-uuid}'), member('John', '{john-uuid}')] }
        : {
          values: [member('Jolly(김은진)', '{jolly-uuid}')],
          next: `http://127.0.0.1:${(server.address() as { port: number }).port}/2.0/workspaces/workspace/members?pagelen=100&page=2`,
        });
      return;
    }

    if (request.method === 'POST' && path === '/2.0/repositories/workspace/repo/pullrequests') {
      createdPullRequest = body as Record<string, unknown>;
      respondJson(response, {
        id: 1,
        state: 'OPEN',
        ...createdPullRequest,
      });
      return;
    }

    respondJson(response, { error: { message: 'not found' } }, 404);
  }

  return {
    env: {
      BB_API_BASE_URL: `http://127.0.0.1:${address.port}/2.0`,
      BITBUCKET_USERNAME: 'user',
      BITBUCKET_APP_PASSWORD: 'token',
    },
    requests,
    get createdPullRequest() {
      return createdPullRequest;
    },
    close: () => new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    }),
  };
}

function respondJson(response: ServerResponse, payload: unknown, statusCode = 200): void {
  response.writeHead(statusCode, { 'Content-Type': 'application/json' });
  response.end(JSON.stringify(payload));
}

function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let body = '';
    request.setEncoding('utf8');
    request.on('data', (chunk: string) => { body += chunk; });
    request.on('end', () => resolve(body));
    request.on('error', reject);
  });
}

function listen(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
}

function runBb(args: string[], env: Record<string, string>): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['dist/cli.js', ...args], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        ...env,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk.toString(); });
    child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}
