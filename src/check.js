/**
 * Shared pure logic for oss-check (used by both the GitHub Pages app and CLI).
 * Zero dependencies.
 */

export const DEFAULT_TARGET = 100;

/**
 * Returns the UTC ISO date string (YYYY-MM-DD) for 12 months before `now`.
 */
export function getWindowStartDate(now = new Date()) {
  const start = new Date(Date.UTC(now.getUTCFullYear() - 1, now.getUTCMonth(), now.getUTCDate()));
  return start.toISOString().slice(0, 10);
}

/**
 * Builds the GitHub issue/PR search query for merged PRs authored by `username`
 * in the last 12 months.
 */
export function buildMergedSearchQuery(username, sinceDate = getWindowStartDate()) {
  return `is:pr is:merged author:${username} merged:>=${sinceDate}`;
}

export function buildOpenSearchQuery(username) {
  return `is:pr is:open author:${username}`;
}

/**
 * Extracts `owner/repo` from a GitHub REST search item.
 */
export function extractRepoFromItem(item) {
  if (item?.repository?.nameWithOwner) return item.repository.nameWithOwner;
  const repoUrl = item?.repository_url || '';
  const match = /\/repos\/([^/]+\/[^/]+)$/.exec(repoUrl);
  return match ? match[1] : '';
}

/**
 * Builds the ordered list of 12 UTC month keys ending at `now`.
 */
export function buildMonthKeys(now = new Date()) {
  const keys = [];
  for (let offset = 11; offset >= 0; offset -= 1) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - offset, 1));
    keys.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`);
  }
  return keys;
}

/**
 * Summarizes merged PR items returned by GitHub search.
 * Excludes repositories owned directly by `username` (case-insensitive).
 */
export function summarizeMergedPrs(items, username, options = {}) {
  const target = Number.isFinite(options.target) && options.target > 0 ? Math.floor(options.target) : DEFAULT_TARGET;
  const now = options.now instanceof Date ? options.now : new Date();
  const sinceDate = options.sinceDate || getWindowStartDate(now);
  const totalCount = Number.isFinite(options.totalCount) ? options.totalCount : items.length;
  const ownerLower = String(username || '').trim().toLowerCase();

  const seen = new Set();
  const external = [];
  let ownSkipped = 0;

  for (const item of items || []) {
    const repo = extractRepoFromItem(item);
    if (!repo) continue;
    const key = `${repo}#${item.number}`;
    if (seen.has(key)) continue;
    seen.add(key);

    const [repoOwner] = repo.split('/');
    if (ownerLower && repoOwner.toLowerCase() === ownerLower) {
      ownSkipped += 1;
      continue;
    }

    const closedAt = item.closed_at || item.closedAt || item.pull_request?.merged_at || '';
    external.push({
      repo,
      owner: repoOwner,
      number: item.number,
      title: item.title || '',
      url: item.html_url || item.url || `https://github.com/${repo}/pull/${item.number}`,
      closedAt,
    });
  }

  const repoCounts = new Map();
  const owners = new Set();
  const monthKeys = buildMonthKeys(now);
  const monthCounts = new Map(monthKeys.map((k) => [k, 0]));

  for (const pr of external) {
    repoCounts.set(pr.repo, (repoCounts.get(pr.repo) || 0) + 1);
    owners.add(pr.owner);
    const monthKey = typeof pr.closedAt === 'string' ? pr.closedAt.slice(0, 7) : '';
    if (monthCounts.has(monthKey)) {
      monthCounts.set(monthKey, monthCounts.get(monthKey) + 1);
    }
  }

  const topRepos = [...repoCounts.entries()]
    .map(([repo, count]) => ({ repo, count }))
    .sort((a, b) => b.count - a.count || a.repo.localeCompare(b.repo));

  const recent = [...external]
    .sort((a, b) => String(b.closedAt).localeCompare(String(a.closedAt)))
    .slice(0, 10);

  const totalExternal = external.length;
  const remaining = Math.max(0, target - totalExternal);
  const truncated = Boolean(options.truncated) || totalCount > (items || []).length;

  return {
    username,
    sinceDate,
    target,
    totalExternal,
    ownSkipped,
    remaining,
    eligible: totalExternal >= target,
    uniqueRepos: repoCounts.size,
    uniqueOwners: owners.size,
    topRepos,
    monthly: monthKeys.map((month) => ({ month, count: monthCounts.get(month) || 0 })),
    recent,
    truncated,
    searchTotal: totalCount,
  };
}

/**
 * Generates a short, plain-English application paragraph grounded in real counts.
 */
export function formatApplicationBlurb(summary) {
  const topList = summary.topRepos
    .slice(0, 6)
    .map((r) => `${r.repo} (${r.count})`)
    .join(', ');
  const repoWord = summary.uniqueRepos === 1 ? 'repository' : 'repositories';
  const ownerWord = summary.uniqueOwners === 1 ? 'owner' : 'owners';
  const head = `In the last 12 months (since ${summary.sinceDate}), I have authored ${summary.totalExternal} merged pull requests across ${summary.uniqueRepos} external ${repoWord} (${summary.uniqueOwners} ${ownerWord}) that I do not own.`;
  const tail = topList ? ` Most active repos: ${topList}.` : '';
  const profile = summary.username ? ` GitHub: https://github.com/${summary.username}` : '';
  return `${head}${tail}${profile}`;
}

/**
 * Generates a concise markdown summary suitable for sharing in issues or posts.
 */
export function formatMarkdownSummary(summary) {
  const status = summary.eligible
    ? `Meets threshold (${summary.totalExternal}/${summary.target})`
    : `${summary.totalExternal}/${summary.target} (${summary.remaining} to go)`;
  const lines = [
    `### ${summary.username} — ${status}`,
    '',
    `- Merged external PRs since \`${summary.sinceDate}\`: **${summary.totalExternal}**`,
    `- Unique repos: **${summary.uniqueRepos}** across **${summary.uniqueOwners}** owners`,
  ];
  if (summary.topRepos.length > 0) {
    lines.push('', '| Repository | Merged PRs |', '| :--- | ---: |');
    for (const r of summary.topRepos.slice(0, 10)) {
      lines.push(`| ${r.repo} | ${r.count} |`);
    }
  }
  lines.push('', '_Unofficial estimate via [oss-check](https://greatjack12.github.io/oss-check/)_');
  return lines.join('\n');
}

/**
 * Renders a compact terminal report with a progress bar.
 */
export function formatCliReport(summary, openPrs = null) {
  const barWidth = 24;
  const filled = Math.min(barWidth, Math.round((summary.totalExternal / summary.target) * barWidth));
  const bar = `${'#'.repeat(filled)}${'-'.repeat(barWidth - filled)}`;
  const verdict = summary.eligible
    ? 'ELIGIBLE (meets 100+ threshold)'
    : `${summary.remaining} more merged external PR${summary.remaining === 1 ? '' : 's'} needed`;

  const lines = [
    `${summary.username} · since ${summary.sinceDate}`,
    `[${bar}] ${summary.totalExternal}/${summary.target} · ${verdict}`,
    `Repos: ${summary.uniqueRepos} · Owners: ${summary.uniqueOwners}${summary.ownSkipped ? ` · Own-repo PRs excluded: ${summary.ownSkipped}` : ''}`,
  ];

  if (summary.truncated) {
    lines.push(`Note: GitHub search reported ${summary.searchTotal} total matches; results may be capped.`);
  }

  if (summary.topRepos.length > 0) {
    lines.push('', 'Top external repositories:');
    for (const r of summary.topRepos.slice(0, 12)) {
      lines.push(`  ${String(r.count).padStart(3)}  ${r.repo}`);
    }
  }

  if (Array.isArray(openPrs) && openPrs.length > 0) {
    lines.push('', `Open external PRs (${openPrs.length}):`);
    for (const pr of openPrs.slice(0, 15)) {
      const flags = [];
      if (pr.reviewDecision === 'CHANGES_REQUESTED') flags.push('CHANGES_REQUESTED');
      if (pr.mergeStateStatus === 'DIRTY') flags.push('CONFLICT');
      if (pr.mergeStateStatus === 'UNSTABLE') flags.push('CI_UNSTABLE');
      const tag = flags.length ? ` [${flags.join(', ')}]` : '';
      lines.push(`  ${pr.repo}#${pr.number}${tag} ${pr.title}`);
    }
  }

  lines.push(
    '',
    'Disclaimer: Unofficial estimate of the Active Contributors rule only (excludes org ownership you may hold).',
  );
  return lines.join('\n');
}
