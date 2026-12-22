export const SKILL_MARKER = '<!-- Installed by "bb skill setup". Remove it with "bb skill remove". -->';

export const SKILL_STUB = `---
name: bb
description: Use the bb CLI for Bitbucket Cloud work, with commands shaped like gh. List, view and diff pull requests, create a pull request with reviewers, upload screenshots for a pull request description, merge or check out a pull request, view or clone a repository, search code across a workspace, and call the Bitbucket REST API. Use when the user asks for something on Bitbucket, or asks for a pull request in a repository whose origin is bitbucket.org. Not for GitHub repositories.
---
${SKILL_MARKER}

Run \`bb skill show\` and follow the guide it prints. The guide comes from the installed bb CLI, so it describes the commands available in that version.

If the command fails, the installed bb version predates the guide. Use \`bb --help\` and \`bb <command> --help\` instead.
`;

export const SKILL_GUIDE = `# bb

bb is a command line interface for Bitbucket Cloud, shaped like gh. Run one command per request. There is no fixed workflow.

## 1. Before the first command

| Check | Command | If it fails |
|---|---|---|
| bb runs | \`bb --version\` | Tell the user bb is not installed and stop. |
| Logged in | \`bb auth status\` | Exit code 1 means no stored login. Do the login steps below. |

### Login

\`bb auth login\` reads the email and the API token from the terminal, so an agent cannot complete it.

1. Run \`bb auth guide\` and explain in plain words how to create the token.
2. Ask the user to run \`bb auth login --with-token\` in their own terminal.
3. Run \`bb auth status\` again, then continue with the original request.

Do not ask the user to paste the token into the conversation. Do not pass the token with \`-p\`. Do not read or print the token.

## 2. Commands

The repository comes from the \`origin\` remote of the current folder. Add \`-R <workspace>/<repo>\` for another repository. Add \`--json\` when you need to process the result. Run \`bb <command> --help\` for every option.

| Task | Command |
|---|---|
| List pull requests | \`bb pr list [-s OPEN|MERGED|DECLINED|SUPERSEDED] [-l <count>]\` |
| View a pull request | \`bb pr view <id>\` |
| Show a pull request diff | \`bb pr diff <id>\` |
| Open the diff in the review UI | \`bb pr review <id>\` or \`bb pr diff <id> --web\` |
| Create a pull request | \`bb pr create -t <title> (-b <body> | --body-file <file>) -H <source branch> -B <destination branch> [-r <reviewer>]... [--default-reviewers]\` |
| Upload images | \`bb pr attach <files...>\` |
| Merge a pull request | \`bb pr merge <id> [-m <message>] [--close-source-branch]\` |
| Check out a pull request branch | \`bb pr checkout <id>\` |
| View a repository | \`bb repo view [<workspace>/<repo>]\` |
| Clone a repository | \`bb repo clone <workspace>/<repo> [<directory>]\` |
| Search code | \`bb search code <term> [-w <workspace>] [-r <repo>]... [-L <count>]\` |
| Call the REST API | \`bb api <path> [-X <method>] [-f key=value]... [-F key=<JSON>]...\` |

- \`bb pr create\` sends the pull request to \`main\` when \`-B\` is missing. Always pass \`-B\`.
- \`bb pr create\` does not push. The source branch must exist on the remote.
- Pass a description longer than one line with \`--body-file <file>\`. Do not read the file inside the command, as in \`-b "$(cat <file>)"\`. \`-b\` and \`--body-file\` cannot be used together.
- \`bb pr create\` asks for a missing title, source branch or description on the terminal. Pass all of them so the command does not wait for input.
- \`bb search code\` searches the default branch only.

### Tasks without a dedicated command

Use \`bb api\` for a pull request comment, a description edit and an approval.

\`\`\`sh
bb api -X POST /repositories/<workspace>/<repo>/pullrequests/<id>/comments -F content='{"raw":"<text>"}'
bb api -X PUT /repositories/<workspace>/<repo>/pullrequests/<id> -f title="<current title>" -f description="<new description>"
bb api -X POST /repositories/<workspace>/<repo>/pullrequests/<id>/approve
\`\`\`

- A description edit must send the title too. To keep the title, read it with \`bb pr view <id> --json\` and send it unchanged.

## 3. Writes

| Kind | Commands | Rule |
|---|---|---|
| Read | \`pr list\`, \`pr view\`, \`pr diff\`, \`repo view\`, \`search code\`, \`api\` with GET | Run without asking. |
| Write | \`pr create\`, \`pr attach\`, \`pr checkout\`, \`repo clone\`, \`api\` with POST or PUT | Show what will be written and where, then wait for the user to confirm. |
| Hard to undo | \`pr merge\`, \`api\` with DELETE | Repeat the pull request id, both branches and the merge options, then wait for the user to confirm. One confirmation covers one run. |

- A request to write is not a confirmation. Show the exact content first.
- Do only what the user asked. A request to create a pull request does not include a merge.
- When another skill calls bb and defines its own confirmation steps, follow that skill.

## 4. Example: a pull request with screenshots

1. Upload the images. The command prints one Markdown line for each image.

\`\`\`sh
bb pr attach before.png after.png
\`\`\`

2. Put the printed \`![...](...)\` lines into the description file.
3. Create the pull request from the file.

\`\`\`sh
bb pr create -t "<title>" --body-file pr-body.md -H <source branch> -B <destination branch>
\`\`\`

- Images go to the repository Downloads. Everyone who can read the repository can see them.

## 5. Errors

Show the error text as it is. Add the meaning below when it applies. Do not repeat the same command unchanged.

| Error | Meaning | Action |
|---|---|---|
| 401 | The token is expired or wrong. | Ask the user to run \`bb auth login --with-token\` again. |
| 403 | The account has no permission on the repository, or the token lacks a scope. | Say which repository and which permission is needed. \`bb auth guide\` lists the scopes. |
| 404 | The repository or pull request does not exist, or the account cannot read it. | Check the \`-R\` value and the id. |
| \`Not logged in\` | No stored login. | Do the login steps in section 1. |
`;
