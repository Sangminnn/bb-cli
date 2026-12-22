import { CliError, isRecord } from './errors.js';

export type InlineLocation = { path: string; from?: number; to?: number; start_from?: number; start_to?: number };

export type ReviewMessage = { id: string; body: string };

export type ReviewCommentPlan = {
  threadId: string;
  label: string;
  filePath: string;
  position: Record<string, unknown>;
  inline: InlineLocation;
  messages: ReviewMessage[];
};

type LineRange = { start: number; end: number };

export function planReviewComments(payload: unknown, author: string): ReviewCommentPlan[] {
  if (!isRecord(payload) || !Array.isArray(payload.threads)) {
    throw new CliError('REVIEW_FILE_INVALID The review file has no "threads" list. Use the output of `difit comment get --format json`.');
  }
  return payload.threads.flatMap((thread): ReviewCommentPlan[] => {
    if (!isRecord(thread)) return [];
    const messages = messagesBy(thread.messages, author);
    if (messages.length === 0) return [];
    const threadId = typeof thread.id === 'string' ? thread.id : '';
    const path = thread.filePath;
    const position = thread.position;
    if (typeof path !== 'string' || !isRecord(position)) {
      throw new CliError(`REVIEW_FILE_INVALID Thread "${threadId}" has no file path or position.`);
    }
    const range = lineRange(position.line);
    if (!range) throw new CliError(`REVIEW_FILE_INVALID Thread "${threadId}" has no line number.`);
    const isOldSide = position.side === 'old';
    return [{ threadId, label: locationLabel(path, range, isOldSide), filePath: path, position, inline: inlineLocation(path, range, isOldSide), messages }];
  });
}

function messagesBy(messages: unknown, author: string): ReviewMessage[] {
  if (!Array.isArray(messages)) return [];
  return messages.flatMap((message): ReviewMessage[] => {
    if (!isRecord(message) || message.author !== author || typeof message.body !== 'string') return [];
    const body = message.body.trim();
    return body ? [{ id: typeof message.id === 'string' ? message.id : body, body }] : [];
  });
}

function lineRange(line: unknown): LineRange | undefined {
  if (typeof line === 'number') return { start: line, end: line };
  if (isRecord(line) && typeof line.start === 'number' && typeof line.end === 'number') return { start: line.start, end: line.end };
  return undefined;
}

function inlineLocation(path: string, range: LineRange, isOldSide: boolean): InlineLocation {
  const isSingleLine = range.start === range.end;
  if (isOldSide) return isSingleLine ? { path, from: range.end } : { path, start_from: range.start, from: range.end };
  return isSingleLine ? { path, to: range.end } : { path, start_to: range.start, to: range.end };
}

function locationLabel(path: string, range: LineRange, isOldSide: boolean): string {
  const lines = range.start === range.end ? `L${range.end}` : `L${range.start}-L${range.end}`;
  return `${path}:${lines}${isOldSide ? ' (old)' : ''}`;
}
