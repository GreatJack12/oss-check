#!/usr/bin/env node
/**
 * Zero-dependency CLI for oss-check.
 * Uses `gh` automatically if available and authenticated (higher rate limit + review states),
 * otherwise falls back to GitHub's public REST API.
 */

import { execFileSync } from 'node:child_process';
import {
  buildFindIssuesQuery,
  buildMergedSearchQuery,
  buildOpenSearchQuery,
  computeMedianMergeHours,
  DEFAULT_TARGET,
  formatApplicationBlurb,
  formatCliReport,
  formatFindReport,
  formatMarkdownSummary,
  getDaysAgoDate,
  getWindowStartDate,
  openExternalPrs,
  parseFailUnder,
  thresholdExitCode,
  rankCandidateIssues,
  searchMergedWindow,
  summarizeMergedPrs,
} from '../src/check.js';

function parseArgs(argv) {
  const opts = {
    mode: 'check',
    username: '',
    target: DEFAULT_TARGET,
    label: 'good first issue',
    language: '',
    days: 14,
    limit: 15,
    json: false,
    markdown: false,
    blurb: false,
    open: false,
    help: false,
  };
  let start = 0;
  if (argv[0] === 'find') {
    opts.mode = 'find';
    start = 1;
  }
  for (let i = start; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') opts.help = true;
    else if (arg === '--json') opts.json = true;
    else if (arg === '--markdown' || arg === '--md') opts.markdown = true;
    else if (arg === '--blurb') opts.blurb = true;
    else if (arg === '--open') opts.open = true;
    else if (arg === '--label' && argv[i + 1]) opts.label = argv[++i];
    else if ((arg === '--lang' || arg === '--language') && argv[i + 1]) opts.language = argv[++i];
    else if (arg === '--days' && argv[i + 1]) opts.days = Number(argv[++i]);
    else if (arg === '--limit' && argv[i + 1]) opts.limit = Number(argv[++i]);
    else if (arg === '--fail-under') opts.failUnder = parseFailUnder(argv[++i]);
    else if (arg === '--target' && argv[i + 1]) opts.target = Number(argv[++i]);
    else if (!arg.startsWith('-') && !opts.username) opts.username = arg.replace(/^@/, '').trim();
  }
  return opts;
}

function tryGhJson(args) {
  try {
    const out = execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    return out.trim() ? JSON.parse(out) : null;
  } catch {
    return null;
  }
}

// gh search prs doesn't expose review or merge state. Request them together
// for the external results of the single, 50-PR search below.
function getOpenStatuses(ids) {
  const result = tryGhJson([
    'api', 'graphql',
    '-f', 'query=query($ids:[ID!]!) { nodes(ids:$ids) { ... on PullRequest { id reviewDecision mergeStateStatus } } }',
    ...ids.flatMap((id) => ['-f', `ids[]=${id}`]),
  ]);
  return result?.data?.nodes;
}

// A large search can span multiple windows of the public search API quota.
let restResetAt = 0;
async function fetchRestSearch(query, maxPages = 5, canSplit = false) {
  const items = [];
  let totalCount = 0;
  for (let page = 1; page <= maxPages; page += 1) {
    const delay = restResetAt - Date.now();
    if (delay > 0) {
      console.error(`Waiting ${Math.ceil(delay / 1000)}s for GitHub's public search quota to reset.`);
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
    const url = `https://api.github.com/search/issues?q=${encodeURIComponent(query)}&per_page=100&page=${page}&sort=updated&order=desc`;
    const res = await fetch(url, {
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'oss-check/1.0.0',
      },
    });
    if (!res.ok) {
      const msg = res.status === 403 || res.status === 429
        ? 'GitHub public API rate limit reached. Sign in with `gh auth login` or wait a minute.'
        : `GitHub API returned HTTP ${res.status}.`;
      throw new Error(msg);
    }
    if (res.headers?.get('x-ratelimit-remaining') === '0') {
      restResetAt = Number(res.headers.get('x-ratelimit-reset')) * 1000 + 1000;
    }
    const data = await res.json();
    totalCount = data.total_count ?? items.length;
    const batch = Array.isArray(data.items) ? data.items : [];
    items.push(...batch);
    // Avoid paging through a result we already know must be split.
    if (canSplit && totalCount > maxPages * 100) break;
    if (batch.length < 100 || items.length >= totalCount) break;
  }
  return { items, totalCount, truncated: totalCount > items.length };
}

async function runFind(opts) {
  const sinceDate = getDaysAgoDate(opts.days);
  const query = buildFindIssuesQuery({
    label: opts.label,
    language: opts.language,
    sinceDate,
    maxComments: 2,
  });
  const rest = await fetchRestSearch(query, 1);
  const issues = rankCandidateIssues(rest.items, { limit: opts.limit });

  const mergeSpeeds = new Map();
  const uniqueRepos = [...new Set(issues.map((i) => i.repo))].slice(0, 6);
  for (const repo of uniqueRepos) {
    const prs = tryGhJson(['api', `repos/${repo}/pulls?state=closed&per_page=15&sort=updated&direction=desc`]);
    if (Array.isArray(prs)) {
      const mergedOnly = prs.filter((p) => p.merged_at);
      const median = computeMedianMergeHours(mergedOnly);
      if (median !== null) mergeSpeeds.set(repo, median);
    }
  }

  if (opts.json) {
    console.log(JSON.stringify({ query, issues, mergeSpeedHours: Object.fromEntries(mergeSpeeds) }, null, 2));
  } else {
    console.log(formatFindReport(issues, mergeSpeeds));
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(
      [
        'oss-check [username] [options]',
        'oss-check find [--label <label>] [--lang <lang>] [--days <n>] [--limit <n>] [--json]',
        '',
        'Checks merged external PRs in the last 12 months (Active Contributors rule),',
        'or finds fresh, unclaimed open issues on active repos.',
        '',
        'Options:',
        '  --open         Also list open external PRs',
        '  --markdown     Output a copy-paste markdown table',
        '  --blurb        Output a plain-English application paragraph',
        '  --json         Output structured JSON',
        '  --fail-under <n>  Exit 1 below n merged external PRs (non-negative integer)',
        '  --target <n>   Custom PR target (default: 100)',
        '  -h, --help     Show help',
      ].join('\n'),
    );
    return;
  }

  if (opts.mode === 'find') {
    await runFind(opts);
    return;
  }

  let username = opts.username;
  if (!username) {
    const me = tryGhJson(['api', 'user']);
    if (me?.login) username = me.login;
  }
  if (!username) {
    console.error('Usage: oss-check <github-username> [--open] [--markdown] [--blurb] [--json]');
    process.exitCode = 1;
    return;
  }

  const now = new Date();
  const sinceDate = getWindowStartDate(now);
  const untilDate = now.toISOString().slice(0, 10);
  const { items, totalCount, truncated } = await searchMergedWindow(sinceDate, untilDate, async (from, to) => {
    // gh only returns an array. At its limit we cannot tell whether more PRs exist.
    const limit = 1000;
    const prs = tryGhJson([
      'search', 'prs',
      '--author', username,
      '--merged',
      '--merged-at', `${from}..${to}`,
      '--limit', String(limit),
      '--json', 'repository,number,title,url,closedAt',
    ]);
    if (Array.isArray(prs)) {
      return { items: prs, totalCount: prs.length, truncated: prs.length >= limit };
    }
    return fetchRestSearch(buildMergedSearchQuery(username, from, to), limit / 100, from !== to);
  });

  const summary = summarizeMergedPrs(items, username, {
    now,
    target: opts.target,
    sinceDate,
    totalCount,
    truncated,
  });

  process.exitCode = thresholdExitCode(summary.totalExternal, opts.failUnder);

  let openPrs = null;
  if (opts.open) {
    const ghOpen = tryGhJson([
      'search', 'prs',
      '--author', username,
      '--state', 'open',
      '--limit', '50',
      '--json', 'id,repository,number,title,url',
    ]);
    if (Array.isArray(ghOpen)) {
      openPrs = openExternalPrs(ghOpen, username, getOpenStatuses);
    } else {
      const restOpen = await fetchRestSearch(buildOpenSearchQuery(username), 1);
      openPrs = openExternalPrs(restOpen.items, username);
    }
  }

  if (opts.json) {
    console.log(JSON.stringify({ summary, ...(openPrs ? { openPrs } : {}) }, null, 2));
  } else if (opts.markdown) {
    console.log(formatMarkdownSummary(summary));
  } else if (opts.blurb) {
    console.log(formatApplicationBlurb(summary));
  } else {
    console.log(formatCliReport(summary, openPrs));
  }
}

main().catch((err) => {
  console.error(`oss-check: ${err.message}`);
  process.exitCode = 1;
});
