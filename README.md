# DevAgent

Terminal coding agent with Agent / Plan / Ask modes and a built-in Git mode.

```bash
bun install
cp ai/.env.example ai/.env   # fill OPENROUTER_API_KEY + OPENROUTER_DEFAULT_MODEL
bun run index.ts wakeup
```

## Git mode
Pick **Git** from the main menu. Everything is local git except the optional AI commit message.

| Action | What it does | Tokens |
| --- | --- | --- |
| Status dashboard | branch, ahead/behind, staged / modified / untracked | 0 |
| Stage / unstage | checkbox list, secrets (`.env`, `*.pem`) start unchecked | 0 |
| Commit | manual message, or AI draft you can edit | 0 or ~1k |
| Push / Pull | auto upstream, fast-forward-only pull | 0 |
| Branches, History, Diff | switch/create, last 15 commits, coloured diff | 0 |
| Open pull request | title/body from your commit subjects | 0 |
| Publish to GitHub | creates the repo, adds `origin`, pushes | 0 |

### Connect your GitHub account
Choose **GitHub account** in Git mode, then either log in with the GitHub CLI or paste a
Personal Access Token (`repo` scope). Or set `GITHUB_TOKEN` in your environment.
The token is stored in `~/.devagent/github.json` (mode 600), never in the repo or remote URL.

### Keeping token use low
- Set `OPENROUTER_LIGHT_MODEL` to a cheap model: it is used only for commit messages.
- The AI sees at most ~3.5k characters of diff (+/- lines only, lockfiles and minified files excluded).
