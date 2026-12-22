import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { parse } from 'node:path';
import { Command } from 'commander';
import { BitbucketClient } from '../bitbucket/client.js';
import { loadCredentials } from '../config/credentials.js';
import { CliError, isRecord } from '../errors.js';
import { compactText, printJson, printTable } from '../format.js';
import { checkoutPullRequest } from '../git/checkout.js';
import { inferRepoRef, repoPath } from '../git/remote.js';
import { prompt } from '../prompt.js';
import { planReviewComments, type ReviewCommentPlan } from '../review-comments.js';
import { findFreePort, firstAddedLine, startLiveCommentSync } from '../review-live.js';
import { openReviewUi } from '../review-ui.js';

export function registerPr(program: Command): void {
  const pr = program.command('pr').description('Work with Bitbucket pull requests');

  pr.command('list')
    .description('List pull requests')
    .option('-R, --repo <repo>', 'workspace/repo')
    .option('-s, --state <state>', 'OPEN, MERGED, DECLINED, SUPERSEDED', 'OPEN')
    .option('-l, --limit <limit>', 'maximum number of pull requests', '20')
    .option('--json', 'Print raw JSON')
    .action(async (options: { repo?: string; state: string; limit: string; json?: boolean }) => {
      const { client, ref } = await context(options.repo);
      const path = `${repoPath(ref)}/pullrequests?state=${encodeURIComponent(options.state)}&pagelen=${encodeURIComponent(options.limit)}`;
      const result = await client.request(path);
      if (options.json) return printJson(result);
      const values = isRecord(result) && Array.isArray(result.values) ? result.values : [];
      printTable(values.map((item) => summarizePr(item)), ['id', 'state', 'title', 'source', 'destination', 'author']);
    });

  pr.command('view')
    .description('View a pull request')
    .argument('<id>', 'pull request id')
    .option('-R, --repo <repo>', 'workspace/repo')
    .option('--json', 'Print raw JSON')
    .action(async (id: string, options: { repo?: string; json?: boolean }) => {
      const { client, ref } = await context(options.repo);
      const result = await client.request(`${repoPath(ref)}/pullrequests/${encodeURIComponent(id)}`);
      if (options.json) return printJson(result);
      printPr(result);
    });

  pr.command('diff')
    .description('Show or open a pull request diff')
    .argument('<id>', 'pull request id')
    .option('-R, --repo <repo>', 'workspace/repo')
    .option('--web', 'Open the diff in the bundled review UI')
    .option('--agent', 'Enable review-ui agent ping-pong while opened with --web')
    .option('--mode <mode>', 'review UI diff mode: split or unified', 'split')
    .action(async (id: string, options: { repo?: string; web?: boolean; agent?: boolean; mode: 'split' | 'unified' }) => {
      const { client, ref } = await context(options.repo);
      const diff = await fetchPullRequestDiff(client, ref, id);
      if (options.web) {
        const metadata = await fetchPullRequestMetadata(client, ref, id).catch(() => undefined);
        await openReviewUi({ diff, agent: options.agent, mode: options.mode, metadata });
        return;
      }
      process.stdout.write(diff);
    });

  pr.command('review')
    .description('Open a pull request diff in the bundled review UI')
    .argument('<id>', 'pull request id')
    .option('-R, --repo <repo>', 'workspace/repo')
    .option('--agent', 'Enable agent ping-pong in review UI')
    .option('--mode <mode>', 'review UI diff mode: split or unified', 'split')
    .option('--clean', 'Start with a clean review session')
    .option('--live', 'Experimental: post each comment you submit in the review UI to the pull request right away')
    .action(async (id: string, options: { repo?: string; agent?: boolean; mode: 'split' | 'unified'; clean?: boolean; live?: boolean }) => {
      const { client, ref } = await context(options.repo);
      const diff = await fetchPullRequestDiff(client, ref, id);
      const metadata = await fetchPullRequestMetadata(client, ref, id).catch(() => undefined);
      if (!options.live) {
        await openReviewUi({ diff, agent: options.agent, mode: options.mode, clean: options.clean, metadata });
        return;
      }
      const port = await findFreePort();
      const commentsPath = `${repoPath(ref)}/pullrequests/${encodeURIComponent(id)}/comments`;
      console.log(`LIVE Comments you submit in the review UI are posted to pull request #${id} right away.`);
      const noticeLocation = firstAddedLine(diff);
      const stopSync = startLiveCommentSync({
        port,
        notice: noticeLocation && { ...noticeLocation, body: `LIVE MODE: every comment you submit on this screen is posted to pull request #${id} right away. Editing or deleting it here does not change the posted comment.` },
        postComment: async (body) => {
          const result = await client.request(commentsPath, { method: 'POST', body });
          if (!isRecord(result) || typeof result.id !== 'number') throw new CliError('The response has no comment id.');
          return result.id;
        },
      });
      await openReviewUi({ diff, agent: options.agent, mode: options.mode, clean: true, metadata, port }).finally(stopSync);
    });

  pr.command('create')
    .description('Create a pull request')
    .option('-R, --repo <repo>', 'workspace/repo')
    .option('-t, --title <title>', 'pull request title')
    .option('-b, --body <body>', 'pull request description')
    .option('--body-file <file>', 'read the pull request description from a file')
    .option('-H, --head <branch>', 'source branch')
    .option('-B, --base <branch>', 'destination branch', 'main')
    .option('--close-source-branch', 'close source branch after merge')
    .option('--default-reviewers', 'Add repository default reviewers except the current user')
    .option('-r, --reviewer <reviewer...>', 'Add reviewers by display name, nickname, {uuid} or account id')
    .option('--json', 'Print raw JSON')
    .action(async (options: { repo?: string; title?: string; body?: string; bodyFile?: string; head?: string; base: string; closeSourceBranch?: boolean; defaultReviewers?: boolean; reviewer?: string[]; json?: boolean }) => {
      if (options.body !== undefined && options.bodyFile !== undefined) {
        throw new CliError('BODY_CONFLICT Use either --body or --body-file, not both.');
      }
      const bodyFromFile = options.bodyFile === undefined ? undefined : await readBodyFile(options.bodyFile);
      const { client, ref } = await context(options.repo);
      const title = options.title ?? await prompt('Title');
      const source = options.head ?? await prompt('Source branch');
      const destination = options.base ?? await prompt('Destination branch', { defaultValue: 'main' });
      const body = bodyFromFile ?? options.body ?? await prompt('Description', { defaultValue: '' });
      const requestBody: Record<string, unknown> = {
        title,
        description: body,
        source: { branch: { name: source } },
        destination: { branch: { name: destination } },
        close_source_branch: Boolean(options.closeSourceBranch),
      };

      const reviewers = [
        ...(options.defaultReviewers ? await loadDefaultReviewers(client, ref) : []),
        ...(options.reviewer?.length ? await resolveReviewers(client, ref, options.reviewer) : []),
      ];
      if (options.defaultReviewers || reviewers.length > 0) {
        requestBody.reviewers = reviewers;
      }

      const result = await client.request(`${repoPath(ref)}/pullrequests`, {
        method: 'POST',
        body: requestBody,
      });
      if (options.json) return printJson(result);
      printPr(result);
    });

  pr.command('comment')
    .description('Add a comment to a pull request, or post the comments written in a local review UI as inline comments')
    .argument('<id>', 'pull request id')
    .option('-R, --repo <repo>', 'workspace/repo')
    .option('-b, --body <body>', 'comment text')
    .option('--body-file <file>', 'read the comment text from a file')
    .option('--from-review <file>', 'post inline comments from review UI JSON (`difit comment get --format json`); use - for stdin')
    .option('--author <author>', 'with --from-review, post only messages written by this author', 'User')
    .option('--dry-run', 'with --from-review, print what would be posted without posting')
    .option('--json', 'Print raw JSON')
    .action(async (id: string, options: { repo?: string; body?: string; bodyFile?: string; fromReview?: string; author: string; dryRun?: boolean; json?: boolean }) => {
      const sources = [options.body, options.bodyFile, options.fromReview].filter((source) => source !== undefined);
      if (sources.length !== 1) {
        throw new CliError('COMMENT_SOURCE_REQUIRED Use exactly one of --body, --body-file or --from-review.');
      }
      const commentsPath = async () => {
        const { client, ref } = await context(options.repo);
        return { client, path: `${repoPath(ref)}/pullrequests/${encodeURIComponent(id)}/comments` };
      };

      if (options.fromReview === undefined) {
        const raw = options.bodyFile === undefined ? options.body ?? '' : await readBodyFile(options.bodyFile);
        if (!raw.trim()) throw new CliError('COMMENT_EMPTY The comment text is empty.');
        const { client, path } = await commentsPath();
        const result = await client.request(path, { method: 'POST', body: { content: { raw } } });
        if (options.json) return printJson(result);
        console.log(`Commented on pull request #${id}.`);
        return;
      }

      const plans = planReviewComments(await readReviewFile(options.fromReview), options.author);
      if (options.dryRun) {
        if (options.json) return printJson(plans);
        printReviewPlans(plans);
        return;
      }
      if (plans.length === 0) throw new CliError(`COMMENT_EMPTY The review file has no comments written by "${options.author}".`);

      const { client, path } = await commentsPath();
      const posted: Array<{ threadId: string; label: string; commentIds: number[] }> = [];
      for (const plan of plans) {
        const commentIds: number[] = [];
        for (const { body: raw } of plan.messages) {
          const parentId = commentIds[0];
          const body = parentId === undefined ? { content: { raw }, inline: plan.inline } : { content: { raw }, parent: { id: parentId } };
          const result = await client.request(path, { method: 'POST', body }).catch((error: unknown) => {
            const reason = error instanceof Error ? error.message : String(error);
            const done = posted.map((entry) => entry.threadId).concat(commentIds.length > 0 ? [plan.threadId] : []);
            throw new CliError(`COMMENT_POST_FAILED ${plan.label}: ${reason}\nAlready posted threads: ${done.join(' ') || 'none'}`);
          });
          if (!isRecord(result) || typeof result.id !== 'number') throw new CliError(`COMMENT_POST_FAILED ${plan.label}: the response has no comment id.`);
          commentIds.push(result.id);
        }
        posted.push({ threadId: plan.threadId, label: plan.label, commentIds });
      }
      if (options.json) return printJson(posted);
      for (const entry of posted) console.log(`${entry.label}  (${entry.commentIds.length})`);
      console.log(`Posted ${posted.reduce((total, entry) => total + entry.commentIds.length, 0)} comments on pull request #${id}.`);
      console.log(`Posted threads: ${posted.map((entry) => entry.threadId).join(' ')}`);
    });

  pr.command('attach')
    .description('Upload images to the repository downloads and print Markdown for a pull request description')
    .argument('<files...>', 'image files to upload')
    .option('-R, --repo <repo>', 'workspace/repo')
    .option('--json', 'Print raw JSON')
    .action(async (files: string[], options: { repo?: string; json?: boolean }) => {
      const { client, ref } = await context(options.repo);
      const attachments = await Promise.all(files.map(readAttachment));
      await client.uploadFiles(`${repoPath(ref)}/downloads`, attachments);
      const uploaded = attachments.map((attachment) => {
        const url = `https://bitbucket.org/${ref.workspace}/${ref.repo}/downloads/${encodeURIComponent(attachment.name)}`;
        return { file: attachment.file, name: attachment.name, url, markdown: `![${attachment.label}](${url})` };
      });
      if (options.json) return printJson(uploaded);
      for (const { markdown } of uploaded) console.log(markdown);
    });

  pr.command('merge')
    .description('Merge a pull request')
    .argument('<id>', 'pull request id')
    .option('-R, --repo <repo>', 'workspace/repo')
    .option('-m, --message <message>', 'merge commit message')
    .option('--close-source-branch', 'close source branch')
    .option('--json', 'Print raw JSON')
    .action(async (id: string, options: { repo?: string; message?: string; closeSourceBranch?: boolean; json?: boolean }) => {
      const { client, ref } = await context(options.repo);
      const body: Record<string, unknown> = {
        close_source_branch: Boolean(options.closeSourceBranch),
      };
      if (options.message) body.message = options.message;
      const result = await client.request(`${repoPath(ref)}/pullrequests/${encodeURIComponent(id)}/merge`, { method: 'POST', body });
      if (options.json) return printJson(result);
      console.log(`Merged pull request #${id}.`);
    });

  pr.command('checkout')
    .description('Check out a pull request source branch locally')
    .argument('<id>', 'pull request id')
    .option('-R, --repo <repo>', 'workspace/repo')
    .action(async (id: string, options: { repo?: string }) => {
      const { client, ref } = await context(options.repo);
      const branch = await checkoutPullRequest(client, ref, id);
      console.log(`Checked out ${branch}.`);
    });
}

async function context(repo?: string): Promise<{ client: BitbucketClient; ref: Awaited<ReturnType<typeof inferRepoRef>> }> {
  const credentials = await loadCredentials();
  const ref = await inferRepoRef(repo);
  return { client: new BitbucketClient(credentials), ref };
}

async function readReviewFile(file: string): Promise<unknown> {
  const text = await readFile(file === '-' ? '/dev/stdin' : file, 'utf8').catch(() => {
    throw new CliError(`REVIEW_FILE_NOT_FOUND Could not read file "${file}".`);
  });
  try {
    return JSON.parse(text);
  } catch {
    throw new CliError(`REVIEW_FILE_INVALID "${file}" is not JSON.`);
  }
}

function printReviewPlans(plans: ReviewCommentPlan[]): void {
  if (plans.length === 0) {
    console.log('No comments to post.');
    return;
  }
  for (const plan of plans) {
    console.log(plan.label);
    plan.messages.forEach(({ body }, index) => console.log(`  ${index === 0 ? 'comment' : 'reply'}: ${body}`));
  }
  console.log(`Would post ${plans.reduce((total, plan) => total + plan.messages.length, 0)} comments in ${plans.length} threads.`);
}

type Attachment = { file: string; name: string; label: string; content: Uint8Array };

async function readBodyFile(file: string): Promise<string> {
  return readFile(file, 'utf8').catch(() => {
    throw new CliError(`BODY_FILE_NOT_FOUND Could not read file "${file}".`);
  });
}

async function readAttachment(file: string): Promise<Attachment> {
  const content = await readFile(file).catch(() => {
    throw new CliError(`Could not read file "${file}".`);
  });
  const { name: label, ext } = parse(file);
  const contentHash = createHash('sha256').update(content).digest('hex').slice(0, 8);
  return { file, name: `${label}-${contentHash}${ext}`, label, content };
}

async function loadDefaultReviewers(client: BitbucketClient, ref: Awaited<ReturnType<typeof inferRepoRef>>): Promise<Array<{ uuid: string }>> {
  const [currentUser, defaultReviewers] = await Promise.all([
    client.request('/user'),
    client.request(`${repoPath(ref)}/default-reviewers`),
  ]);

  if (!isRecord(defaultReviewers) || !Array.isArray(defaultReviewers.values)) return [];

  return defaultReviewers.values.flatMap((reviewer): Array<{ uuid: string }> => {
    if (!isRecord(reviewer) || typeof reviewer.uuid !== 'string' || isSameUser(reviewer, currentUser)) return [];
    return [{ uuid: reviewer.uuid }];
  });
}

type ReviewerRef = { uuid: string } | { account_id: string };

const UUID_PATTERN = /^\{[0-9a-f-]+\}$/i;
const ACCOUNT_ID_PATTERN = /^\d+:[0-9a-f-]+$/i;

async function resolveReviewers(
  client: BitbucketClient,
  ref: Awaited<ReturnType<typeof inferRepoRef>>,
  queries: string[],
): Promise<ReviewerRef[]> {
  const directReviewer = (query: string): ReviewerRef | undefined => {
    if (UUID_PATTERN.test(query)) return { uuid: query };
    if (ACCOUNT_ID_PATTERN.test(query)) return { account_id: query };
    return undefined;
  };
  const nameQueries = queries.filter((query) => !directReviewer(query));
  const members = nameQueries.length > 0 ? await loadWorkspaceMembers(client, ref.workspace) : [];

  return queries.map((query) => directReviewer(query) ?? findMemberByName(members, query));
}

type WorkspaceMember = { uuid: string; displayName: string; nickname?: string };

async function loadWorkspaceMembers(client: BitbucketClient, workspace: string): Promise<WorkspaceMember[]> {
  const members: WorkspaceMember[] = [];
  let path: string | undefined = `/workspaces/${encodeURIComponent(workspace)}/members?pagelen=100`;
  while (path) {
    const page = await client.request(path);
    if (!isRecord(page) || !Array.isArray(page.values)) break;
    members.push(...page.values.flatMap(toWorkspaceMember));
    path = typeof page.next === 'string' ? nextPagePath(page.next) : undefined;
  }
  return members;
}

function toWorkspaceMember(membership: unknown): WorkspaceMember[] {
  if (!isRecord(membership) || !isRecord(membership.user)) return [];
  const { uuid, display_name: displayName, nickname } = membership.user;
  if (typeof uuid !== 'string' || typeof displayName !== 'string') return [];
  return [{ uuid, displayName, nickname: typeof nickname === 'string' ? nickname : undefined }];
}

function nextPagePath(nextUrl: string): string {
  const url = new URL(nextUrl);
  return `${url.pathname}${url.search}`;
}

function findMemberByName(members: WorkspaceMember[], query: string): ReviewerRef {
  const normalizedQuery = query.trim().toLowerCase();
  const names = (member: WorkspaceMember) => [member.displayName, member.nickname ?? ''].map((name) => name.toLowerCase());
  const exactMatches = members.filter((member) => names(member).includes(normalizedQuery));
  const partialMatches = members.filter((member) => names(member).some((name) => name.includes(normalizedQuery)));
  const matches = exactMatches.length > 0 ? exactMatches : partialMatches;

  if (matches.length === 1) return { uuid: matches[0].uuid };
  if (matches.length === 0) throw new CliError(`No workspace member matches reviewer "${query}".`);
  const candidates = matches.map((member) => `${member.displayName} ${member.uuid}`).join(', ');
  throw new CliError(`Reviewer "${query}" matches several members: ${candidates}. Use a more specific name or the {uuid}.`);
}

function isSameUser(first: unknown, second: unknown): boolean {
  const firstIdentity = userIdentity(first);
  const secondIdentity = userIdentity(second);
  return (firstIdentity.accountId !== undefined && firstIdentity.accountId === secondIdentity.accountId)
    || (firstIdentity.uuid !== undefined && firstIdentity.uuid === secondIdentity.uuid);
}

function userIdentity(value: unknown): { accountId?: string; uuid?: string } {
  if (!isRecord(value)) return {};
  return {
    accountId: typeof value.account_id === 'string' ? value.account_id : undefined,
    uuid: typeof value.uuid === 'string' ? value.uuid.replace(/[{}]/g, '') : undefined,
  };
}

async function fetchPullRequestDiff(client: BitbucketClient, ref: Awaited<ReturnType<typeof inferRepoRef>>, id: string): Promise<string> {
  const path = `${repoPath(ref)}/pullrequests/${encodeURIComponent(id)}/diff`;
  const diff = await client.requestText(path);
  if (!diff.trim()) throw new CliError(`Pull request #${id} has an empty diff.`);
  return diff;
}

async function fetchPullRequestMetadata(client: BitbucketClient, ref: Awaited<ReturnType<typeof inferRepoRef>>, id: string): Promise<Record<string, unknown>> {
  const pr = await client.request(`${repoPath(ref)}/pullrequests/${encodeURIComponent(id)}`);
  const diffstat = await client.request(`${repoPath(ref)}/pullrequests/${encodeURIComponent(id)}/diffstat?pagelen=100`).catch(() => undefined);
  return {
    provider: 'bitbucket',
    workspace: ref.workspace,
    repo: ref.repo,
    prId: id,
    title: isRecord(pr) && typeof pr.title === 'string' ? pr.title : undefined,
    description: isRecord(pr) && typeof pr.description === 'string' ? pr.description : undefined,
    state: isRecord(pr) && typeof pr.state === 'string' ? pr.state : undefined,
    sourceBranch: isRecord(pr) ? branchName(pr.source) : undefined,
    destinationBranch: isRecord(pr) ? branchName(pr.destination) : undefined,
    author: isRecord(pr) ? displayName(pr.author) : undefined,
    url: htmlUrl(pr),
    changedFiles: changedFilesFromDiffstat(diffstat),
  };
}

function changedFilesFromDiffstat(payload: unknown): Array<Record<string, unknown>> {
  if (!isRecord(payload) || !Array.isArray(payload.values)) return [];
  return payload.values.map((entry) => {
    if (!isRecord(entry)) return {};
    const oldPath = pathFromDiffstatFile(entry.old);
    const newPath = pathFromDiffstatFile(entry.new);
    return {
      path: newPath ?? oldPath,
      oldPath,
      status: typeof entry.status === 'string' ? entry.status : undefined,
      additions: typeof entry.lines_added === 'number' ? entry.lines_added : undefined,
      deletions: typeof entry.lines_removed === 'number' ? entry.lines_removed : undefined,
    };
  }).filter((entry) => entry.path);
}

function pathFromDiffstatFile(value: unknown): string | undefined {
  if (!isRecord(value)) return undefined;
  return typeof value.path === 'string' ? value.path : undefined;
}

function htmlUrl(value: unknown): string | undefined {
  if (!isRecord(value) || !isRecord(value.links) || !isRecord(value.links.html)) return undefined;
  return typeof value.links.html.href === 'string' ? value.links.html.href : undefined;
}

function summarizePr(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) return {};
  return {
    id: value.id,
    state: value.state,
    title: compactText(value.title),
    source: branchName(value.source),
    destination: branchName(value.destination),
    author: displayName(value.author),
  };
}

function printPr(payload: unknown): void {
  if (!isRecord(payload)) return printJson(payload);
  console.log(`#${payload.id ?? '?'} ${payload.title ?? ''}`);
  console.log(`State: ${payload.state ?? ''}`);
  console.log(`Source: ${branchName(payload.source)} -> ${branchName(payload.destination)}`);
  const author = displayName(payload.author);
  if (author) console.log(`Author: ${author}`);
  if (payload.links && isRecord(payload.links) && isRecord(payload.links.html) && typeof payload.links.html.href === 'string') {
    console.log(payload.links.html.href);
  }
  if (payload.description) {
    console.log('');
    console.log(compactText(payload.description));
  }
}

function branchName(value: unknown): string {
  if (!isRecord(value) || !isRecord(value.branch) || typeof value.branch.name !== 'string') return '';
  return value.branch.name;
}

function displayName(value: unknown): string {
  if (!isRecord(value)) return '';
  if (typeof value.display_name === 'string') return value.display_name;
  if (typeof value.nickname === 'string') return value.nickname;
  return '';
}
