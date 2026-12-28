# Contributing to oss-check

Thanks for helping improve `oss-check`. Keep changes small, focused on one issue, and dependency-free.

## Setup

Requires Node.js 20+.

```bash
git clone https://github.com/GreatJack12/oss-check.git
cd oss-check
npm test
```

## Guidelines

- **One issue per PR.** Link it with `Fixes #<number>` in the PR description.
- **Zero runtime dependencies.** Use built-in Node modules and browser APIs only.
- **Shared logic stays in `src/check.js`.** Both `bin/oss-check.mjs` and `index.html` import it directly.
- **Add tests** in `tests/check.test.mjs` for any new parsing, filtering, or formatting behavior.
- **Keep the UI minimal and honest.** Keep the unofficial disclaimer visible and avoid tracking, cookies, or login prompts.

## Before opening a PR

1. Run `npm test` and make sure all tests pass.
2. Check that your diff only touches files needed for the issue.
3. Describe what changed and how you verified it.
