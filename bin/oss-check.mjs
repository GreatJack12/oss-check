#!/usr/bin/env node
/**
 * Zero-dependency CLI for oss-check.
 * Uses `gh` automatically if available and authenticated (higher rate limit + review states),
 * otherwise falls back to GitHub's public REST API.
 */

import { execFileSync } from 'node:child_process';
import {
  buildMergedSearchQuery,
  buildOpenSearchQuery,
  DEFAULT_TARGET,
  extractRepoFromItem,
  formatApplicationBlurb,
  formatCliReport,
  formatMarkdownSummary,
  getWindowStartDate,
  summarizeMergedPrs,
} from '../src/check.js';

function parseArgs(argv) {
  const opts = {
    username: '',
    target: DEFAULT_TARGET,
    json: false,
    markdown: false,
    blurb: false,
    open: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') opts.help = true;
    else if (arg === '--json') opts.json = true;
    else if (arg === '--markdown' || arg === '--md') opts.markdown = true;
    else if (arg === '--blurb') opts.blurb = true;
    else if (arg === '--open') opts.open = true;
    else if (arg === '--target' && argv[i + 1]) {
      opts.target = Number(argv[++i]);
    } else if (!arg.startsWith('-') && !opts.username) {
      opts.username = arg.replace(/^@/, '').trim();
    }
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

async function fetchRestSearch(query, maxPages = 5) {
  const items = [];
  let totalCount = 0;
  for (let page = 1; page <= maxPages; page += 1) {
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
    const data = await res.json();
    totalCount = data.total_count ?? items.length;
    const batch = Array.isArray(data.items) ? data.items : [];
    items.push(...batch);
    if (batch.length < 100 || items.length >= totalCount) break;
  }
  return { items, totalCount, truncated: totalCount > items.length };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(
      [
        'oss-check [username] [options]',
        '',
        'Checks merged external PRs in the last 12 months (Active Contributors rule).',
        '',
        'Options:',
        '  --open         Also list open external PRs (review/conflict flags via gh)',
        '  --markdown     Output a copy-paste markdown table',
        '  --blurb        Output a plain-English application paragraph',
        '  --json         Output structured JSON',
        '  --target <n>   Custom PR target (default: 100)',
        '  -h, --help     Show help',
      ].join('\n'),
    );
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

  const sinceDate = getWindowStartDate();
  const query = buildMergedSearchQuery(username, sinceDate);

  let items = [];
  let totalCount = 0;
  let truncated = false;

  // Prefer authenticated `gh` search for higher rate limits (up to 1000 results).
  const ghMerged = tryGhJson([
    'search', 'prs',
    '--author', username,
    '--merged',
    '--merged-at', `>=${sinceDate}`,
    '--limit', '500',
    '--json', 'repository,number,title,url,closedAt',
  ]);

  if (Array.isArray(ghMerged)) {
    items = ghMerged;
    totalCount = ghMerged.length;
    truncated = ghMerged.length >= 500;
  } else {
    const rest = await fetchRestSearch(query, 5);
    items = rest.items;
    totalCount = rest.totalCount;
    truncated = rest.truncated;
  }

  const summary = summarizeMergedPrs(items, username, {
    target: opts.target,
    sinceDate,
    totalCount,
    truncated,
  });

  let openPrs = null;
  if (opts.open) {
    const ghOpen = tryGhJson([
      'search', 'prs',
      '--author', username,
      '--state', 'open',
      '--limit', '50',
      '--json', 'repository,number,title,url',
    ]);
    if (Array.isArray(ghOpen)) {
      openPrs = ghOpen
        .map((p) => ({
          repo: extractRepoFromItem(p),
          number: p.number,
          title: p.title,
          url: p.url,
        }))
        .filter((p) => p.repo && !p.repo.toLowerCase().startsWith(`${username.toLowerCase()}/`));
    } else {
      const restOpen = await fetchRestSearch(buildOpenSearchQuery(username), 1);
      openPrs = restOpen.items
        .map((p) => ({
          repo: extractRepoFromItem(p),
          number: p.number,
          title: p.title,
          url: p.html_url,
        }))
        .filter((p) => p.repo && !p.repo.toLowerCase().startsWith(`${username.toLowerCase()}/`));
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
