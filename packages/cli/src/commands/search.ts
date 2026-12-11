import { Command } from 'commander';
import { BitbucketClient } from '../bitbucket/client.js';
import { loadCredentials } from '../config/credentials.js';
import { CliError, isRecord } from '../errors.js';
import { compactText, printJson, printTable } from '../format.js';
import { inferRepoRef } from '../git/remote.js';

const MAX_RESULTS_LIMIT = 100;

type CodeSearchFilter =
  | { attribute: 'repository' | 'project'; eq: string }
  | { or: CodeSearchFilter[] };

type SearchCodeOptions = {
  workspace?: string;
  repo?: string[];
  project?: string[];
  limit: string;
  json?: boolean;
};

const resolveWorkspace = async (explicitWorkspace?: string) => {
  if (explicitWorkspace) return explicitWorkspace;
  const inferredRepository = await inferRepoRef().catch(() => undefined);
  if (inferredRepository) return inferredRepository.workspace;
  throw new CliError('Could not infer workspace. Pass --workspace <workspace>.');
};

const parseLimit = (value: string) => {
  const limit = Number(value);
  const isValidLimit = Number.isInteger(limit) && limit >= 1 && limit <= MAX_RESULTS_LIMIT;
  if (!isValidLimit) {
    throw new CliError(`--limit must be an integer between 1 and ${MAX_RESULTS_LIMIT}.`);
  }
  return limit;
};

const combineFilters = (filters: CodeSearchFilter[]): CodeSearchFilter | undefined => {
  if (filters.length === 0) return undefined;
  if (filters.length === 1) return filters[0];
  return { or: filters };
};

const buildFilters = (repositories: string[], projects: string[]) => {
  const repositoryFilter = combineFilters(repositories.map((repository) => ({ attribute: 'repository' as const, eq: repository })));
  const projectFilter = combineFilters(projects.map((project) => ({ attribute: 'project' as const, eq: project })));
  if (repositoryFilter && projectFilter) {
    throw new CliError('Use either --repo or --project, not both.');
  }
  return repositoryFilter ?? projectFilter;
};

const readRepositoryNames = (payload: Record<string, unknown>) => {
  const repositories = Array.isArray(payload.repositories) ? payload.repositories : [];
  const repositoryNameById = new Map<string, string>();
  for (const repository of repositories) {
    if (isRecord(repository) && typeof repository.id === 'string' && typeof repository.name === 'string') {
      repositoryNameById.set(repository.id, repository.name);
    }
  }
  return repositoryNameById;
};

const readFirstMatchedLine = (matchedChunks: unknown[]) => {
  const firstChunk = matchedChunks.find(isRecord);
  if (!firstChunk) return '';
  const matchedLineNumbers = Array.isArray(firstChunk.matched_line_numbers) ? firstChunk.matched_line_numbers : [];
  if (typeof matchedLineNumbers[0] === 'number') return matchedLineNumbers[0];
  if (isRecord(firstChunk.line_range) && typeof firstChunk.line_range.start === 'number') return firstChunk.line_range.start;
  return '';
};

const readFirstSnippet = (matchedChunks: unknown[]) => {
  const firstChunk = matchedChunks.find(isRecord);
  if (!firstChunk || typeof firstChunk.source_code !== 'string') return '';
  return compactText(firstChunk.source_code).slice(0, 80);
};

const toMatchedFileRows = (payload: unknown) => {
  if (!isRecord(payload)) return [];
  const repositoryNameById = readRepositoryNames(payload);
  const matchedFiles = Array.isArray(payload.matched_files) ? payload.matched_files : [];

  return matchedFiles.filter(isRecord).map((matchedFile) => {
    const matchedChunks = Array.isArray(matchedFile.matched_chunks) ? matchedFile.matched_chunks : [];
    const repositoryId = typeof matchedFile.repositoryId === 'string' ? matchedFile.repositoryId : '';
    return {
      repository: repositoryNameById.get(repositoryId) ?? repositoryId,
      path: matchedFile.path ?? '',
      line: readFirstMatchedLine(matchedChunks),
      snippet: readFirstSnippet(matchedChunks),
    };
  });
};

const searchCode = async (searchTerm: string, options: SearchCodeOptions) => {
  const maxResults = parseLimit(options.limit);
  const filters = buildFilters(options.repo ?? [], options.project ?? []);
  const workspace = await resolveWorkspace(options.workspace);
  const credentials = await loadCredentials();
  const client = new BitbucketClient(credentials);

  const result = await client.request(`/workspaces/${encodeURIComponent(workspace)}/codesearch`, {
    method: 'POST',
    body: {
      query: { search_term: searchTerm, ...(filters ? { filters } : {}) },
      config: { max_results: maxResults },
    },
  });

  if (options.json) return printJson(result);
  printTable(toMatchedFileRows(result), ['repository', 'path', 'line', 'snippet']);
};

const collectValues = (value: string, previousValues: string[]) => [...previousValues, value];

export const registerSearch = (program: Command) => {
  const search = program.command('search').description('Search Bitbucket content');

  search.command('code')
    .description('Search code in the default branch of workspace repositories')
    .argument('<search-term>', 'search term (lexical match)')
    .option('-w, --workspace <workspace>', 'workspace slug (defaults to the origin remote workspace)')
    .option('-r, --repo <repo>', 'limit to a repository slug (repeatable)', collectValues, [])
    .option('-p, --project <key>', 'limit to a project key (repeatable)', collectValues, [])
    .option('-L, --limit <number>', `maximum results (1-${MAX_RESULTS_LIMIT})`, '30')
    .option('--json', 'Print raw JSON')
    .action(searchCode);
};
