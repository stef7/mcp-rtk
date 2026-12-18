# Project notes for coding agents

- Never merge a pull request or push to `main`. Push a branch and open a pull request; the owner merges. Force-pushing your own branch is fine when the owner asks for a squash. `.claude/settings.json` blocks the usual commands as a backstop, but the rule holds however a command is written.
- Commits from agent sessions: `stef7 <1480673+stef7@users.noreply.github.com>` is the author and the agent is the committer (`Claude <noreply@anthropic.com>` for Claude). Name your full model in the trailer, e.g. `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Few, small pull requests made of thin commits. Each commit is one discrete change, in a logical order, so each can be reviewed in turn, and passes the checks on its own. Its message says what changed and why.
- Don't hard-wrap sentences in prose in pull request descriptions, issue bodies, issue comments or review comments.
  GitHub renders each newline in those fields as a line break, so text wrapped at a column width comes out ragged.
  Write one sentence per line instead, however long that line gets, and check the rendered result after posting.
  This gives each sentence equal emphasis by starting at the left margin, and balances GitHub's hard-wrap behaviour against long lines being awkward in some text editors.
  This applies to bodies passed via `--body`, `--body-file`, or a heredoc just as much as to text typed into the web UI.
  Hard-wrapping markdown files committed to a repository is a different matter and stays fine.
- Write for any coding agent, not only Claude.
  Shared rules and notes go in `AGENTS.md`, which most agents read.
  Don't commit a `CLAUDE.md` or any other one-tool instruction file: `.gitignore` blocks `CLAUDE.md`, so Claude Code falls back to `AGENTS.md`.
  In instructions, docs, settings and scripts, say "agent" rather than "Claude", and make a rule or guard work for any agent where it can.
  Name a specific tool only where something really applies to that tool alone, such as a commit trailer or a tool's own settings file.
  Don't make the owner depend on one agent or vendor: keep setup, scripts and guards usable by any agent, or by a person working alone, and explain what you did well enough that they could do it next time.
- Keep the repository generic. Never commit a deployed address (a `workers.dev` subdomain or any other hostname of ours), an account or resource ID, or anyone's personal details, whether in code, config, tests, examples, commit messages or pull requests. `wrangler.jsonc` has no IDs on purpose: wrangler creates the KV namespace and D1 database on the first deploy.
- The User-Agent names this server and links to its code (`src/rtk.ts`, from `package.json`), so Right To Know can see openly who is reading. Keep it that way, and add nothing else that identifies the owner to the sites it calls.
- Run `pnpm check` before committing. It must pass. lefthook runs format and lint on each commit and typecheck and tests on each push; don't skip them with `--no-verify` or `LEFTHOOK=0`.
- Node and pnpm versions come from `package.json` (`engines`, `packageManager`), and `.npmrc` refuses any other Node.
- Lint and format with Oxlint and Oxfmt on their defaults, not ESLint or Prettier. Type check with TypeScript 7 and the strict flags in `tsconfig.json`: fix a finding, don't loosen a rule. If a rule is wrong, say so to the owner.
- Prefer `for (const x of xs)` to `.forEach`.
- Tests run in the Workers runtime through `@cloudflare/vitest-plugin`. Test files share one local D1, so every test that loads authorities stays in `test/authorities.test.ts`.
- `scripts/authorities-sql.ts` syncs the CSV into D1 row by row and column by column: it only adds and removes rows, copies the CSV's values into D1 and adds a column for a new header. Never make it drop or rename a column, and never make it assume more of the CSV than the columns its header comment names.
- Workflows: leave a step unnamed when its command says what it does, pin every action to a full commit SHA with a `# vX.Y.Z` comment, give secrets only to the steps that need them, and write to `GITHUB_ENV` and `GITHUB_OUTPUT` through `tee -a` so the log shows the value. Check a required value with `: "${VAR:?}"`. Avoid heredocs, `printf`, `sed` and `$(...)` in workflow steps.
- Use Australian spelling, and no em dashes.
