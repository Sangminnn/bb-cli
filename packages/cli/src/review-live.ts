import { createServer } from 'node:net';
import { planReviewComments, type ReviewCommentPlan } from './review-comments.js';

const POLL_INTERVAL_MS = 1000;
const REVIEW_AUTHOR = 'User';
const STATUS_AUTHOR = 'bb';

export type LiveNotice = { filePath: string; position: { side: 'new'; line: number }; body: string };

type LiveSyncOptions = {
  port: number;
  notice?: LiveNotice;
  postComment: (body: Record<string, unknown>) => Promise<number>;
};

export function firstAddedLine(diff: string): { filePath: string; position: { side: 'new'; line: number } } | undefined {
  let filePath: string | undefined;
  for (const line of diff.split('\n')) {
    if (line.startsWith('+++ ')) {
      filePath = line.startsWith('+++ b/') ? line.slice('+++ b/'.length) : undefined;
      continue;
    }
    const hunk = filePath ? /^@@ -\d+(?:,\d+)? \+(\d+)/.exec(line) : null;
    if (filePath && hunk) return { filePath, position: { side: 'new', line: Number(hunk[1]) } };
  }
  return undefined;
}

export function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.on('error', reject);
    probe.listen(0, () => {
      const address = probe.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      probe.close(() => resolve(port));
    });
  });
}

export function startLiveCommentSync({ port, notice, postComment }: LiveSyncOptions): () => void {
  const reviewUrl = `http://localhost:${port}`;
  const handledMessageIds = new Set<string>();
  const rootCommentIds = new Map<string, number>();
  let isSyncing = false;
  let isNoticeShown = notice === undefined;

  const importComment = (comment: Record<string, unknown>) =>
    fetch(`${reviewUrl}/api/comment-imports`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify([comment]),
    }).catch(() => undefined);

  const addStatusReply = async (plan: ReviewCommentPlan, body: string) => {
    await importComment({ type: 'reply', filePath: plan.filePath, position: plan.position, body, author: STATUS_AUTHOR });
  };

  const postNewMessages = async (plan: ReviewCommentPlan) => {
    for (const message of plan.messages) {
      if (handledMessageIds.has(message.id)) continue;
      handledMessageIds.add(message.id);
      const rootCommentId = rootCommentIds.get(plan.threadId);
      const content = { raw: message.body };
      const body = rootCommentId === undefined ? { content, inline: plan.inline } : { content, parent: { id: rootCommentId } };
      try {
        const commentId = await postComment(body);
        if (rootCommentId === undefined) rootCommentIds.set(plan.threadId, commentId);
        console.log(`POSTED ${plan.label} (comment ${commentId})`);
        await addStatusReply(plan, `Posted to Bitbucket (comment ${commentId}).`);
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        console.error(`POST_FAILED ${plan.label}: ${reason}`);
        await addStatusReply(plan, `Not posted to Bitbucket: ${reason}`);
      }
    }
  };

  const sync = async () => {
    if (isSyncing) return;
    isSyncing = true;
    try {
      const response = await fetch(`${reviewUrl}/api/comments-json`);
      if (response.ok && !isNoticeShown) {
        isNoticeShown = true;
        await importComment({ type: 'thread', ...notice, author: STATUS_AUTHOR });
      }
      if (response.ok) {
        for (const plan of planReviewComments(await response.json(), REVIEW_AUTHOR)) await postNewMessages(plan);
      }
    } catch {
      return;
    } finally {
      isSyncing = false;
    }
  };

  const timer = setInterval(() => void sync(), POLL_INTERVAL_MS);
  return () => clearInterval(timer);
}
