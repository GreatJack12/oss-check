# oss-check

Check whether a GitHub account meets the **Claude for Open Source** Active Contributors rule (`100+` merged PRs into repos you don't own in the last 12 months).

**[Try it live →](https://greatjack12.github.io/oss-check/)** · [Example: GreatJack12](https://greatjack12.github.io/oss-check/?user=GreatJack12) · Zero dependencies · [MIT](./LICENSE)

## What it does

- Counts merged PRs in the exact trailing **12-month UTC window**, excluding repos owned by your username.
- Breaks down **unique repos**, **unique owners**, **monthly activity**, **top repos**, and **open external PRs**.
- Gives you one-click copy buttons for a **share link** (`?user=<name>`), **markdown table**, and **plain-English application summary**.

## CLI (higher rate limits via `gh`)

No install needed:

```bash
npx github:GreatJack12/oss-check <github-username>
npx github:GreatJack12/oss-check find --lang javascript   # find fresh, unclaimed issues
```

`find` searches for open, unassigned `good first issue` / `help wanted` tickets with 0–2 comments created in the last 14 days — and when `gh` is logged in, prints each repo's **median PR merge time** so you can spot fast-merging maintainers right away.

Options:

```text
--open         Also list open external PRs
--markdown     Print a copy-paste markdown summary
--blurb        Print a plain-English application paragraph
--json         Output structured JSON
--target <n>   Custom PR target (default: 100)
--fail-under <n>  Exit 1 if fewer than n external PRs have merged
```

For CI, `oss-check octocat --json --fail-under 10` still prints the report
and exits with status 1 below 10 merged external PRs, or 0 at 10 or more.
The same threshold works with default, Markdown and blurb output. Use a
non-negative integer. This gate is independent of the displayed `--target`.

If you're signed in with [`gh`](https://cli.github.com/), the CLI automatically uses it (higher rate limits than the unauthenticated browser API and auto-detects your username when omitted).

## Disclaimer

Unofficial community tool — not affiliated with Anthropic. It only estimates the **Active Contributors** rule using public GitHub search data. If you are an owner or maintainer of a GitHub organization, subtract PRs merged into that organization's repos manually. No login, no cookies, no analytics.

## Development

```bash
npm test
```
