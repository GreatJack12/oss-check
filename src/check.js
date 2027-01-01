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
export function buildMergedSearchQuery(username, sinceDate = getWindowStartDate(), untilDate) {
  const range = untilDate ? `${sinceDate}..${untilDate}` : `>=${sinceDate}`;
  return `is:pr is:merged author:${username} merged:${range}`;
}

/** GitHub's date ranges include both endpoints. Split on whole UTC days. */
export function buildDateChunks(sinceDate, untilDate, chunks = 2) {
  const day = 86_400_000;
  const start = Date.parse(sinceDate);
  const days = (Date.parse(untilDate) - start) / day + 1;
  if (!Number.isInteger(days) || days < 1 || !Number.isInteger(chunks) || chunks < 1) {
    throw new RangeError('Expected an ordered date range and a positive chunk count');
  }
  const count = Math.min(days, chunks);
  const date = (offset) => new Date(start + offset * day).toISOString().slice(0, 10);
  return Array.from({ length: count }, (_, i) => [
    date(Math.floor(i * days / count)),
    date(Math.floor((i + 1) * days / count) - 1),
  ]);
}

/** Replace a capped result with smaller searches. Keep requests sequential. */
export async function searchMergedWindow(sinceDate, untilDate, search) {
  const result = await search(sinceDate, untilDate);
  if (!result.truncated || sinceDate === untilDate) return result;

  const combined = { items: [], totalCount: 0, truncated: false };
  for (const [from, to] of buildDateChunks(sinceDate, untilDate)) {
    const part = await searchMergedWindow(from, to, search);
    combined.items.push(...part.items);
    combined.totalCount += part.totalCount;
    combined.truncated ||= part.truncated;
  }
  // An earlier total can reveal missing matches if the index changed between searches.
  combined.totalCount = Math.max(result.totalCount, combined.totalCount);
  combined.truncated ||= combined.totalCount > combined.items.length;
  return combined;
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

/** Keep the open PR list usable when GitHub cannot return review details. */
export function openExternalPrs(items, username, getStatuses) {
  const owner = `${username.toLowerCase()}/`;
  const external = items
    .map((item) => ({ item, repo: extractRepoFromItem(item) }))
    .filter(({ repo }) => repo && !repo.toLowerCase().startsWith(owner));

  const ids = external.map(({ item }) => item.id).filter(Boolean);
  const nodes = getStatuses && ids.length ? getStatuses(ids) : null;
  const byId = new Map();
  for (const node of Array.isArray(nodes) ? nodes : []) {
    if (node?.id) byId.set(node.id, node);
  }
  return external.map(({ item, repo }) => {
    const status = byId.get(item.id);
    return {
      repo,
      number: item.number,
      title: item.title,
      url: item.html_url || item.url,
      ...(status && { reviewDecision: status.reviewDecision, mergeStateStatus: status.mergeStateStatus }),
    };
  });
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

/**
 * Returns the UTC date string (YYYY-MM-DD) `days` before `now`.
 */
export function getDaysAgoDate(days = 14, now = new Date()) {
  const safeDays = Number.isFinite(days) && days > 0 ? Math.floor(days) : 14;
  const start = new Date(now.getTime() - safeDays * 86400000);
  return start.toISOString().slice(0, 10);
}

/**
 * Builds a GitHub issue search query for fresh, unclaimed issues with low competition.
 */
export function buildFindIssuesQuery({ label = 'good first issue', language = '', sinceDate = getDaysAgoDate(14), maxComments = 2 } = {}) {
  const parts = ['is:issue', 'is:open', 'no:assignee'];
  if (label) parts.push(`label:"${String(label).replace(/"/g, '')}"`);
  if (Number.isFinite(maxComments) && maxComments >= 0) {
    parts.push(`comments:0..${Math.floor(maxComments)}`);
  }
  if (sinceDate) parts.push(`created:>=${sinceDate}`);
  if (language) parts.push(`language:${String(language).trim()}`);
  return parts.join(' ');
}

/**
 * Computes median merge time in hours from merged PR objects containing created/merged timestamps.
 * Returns null when no valid timestamps exist.
 */
export function computeMedianMergeHours(prs) {
  const hours = [];
  for (const pr of prs || []) {
    const created = Date.parse(pr.created_at || pr.createdAt || '');
    const merged = Date.parse(pr.merged_at || pr.mergedAt || pr.closed_at || pr.closedAt || '');
    if (Number.isFinite(created) && Number.isFinite(merged) && merged >= created) {
      hours.push((merged - created) / 3600000);
    }
  }
  if (!hours.length) return null;
  hours.sort((a, b) => a - b);
  const mid = Math.floor(hours.length / 2);
  return hours.length % 2 === 1 ? hours[mid] : (hours[mid - 1] + hours[mid]) / 2;
}

export function formatMergeSpeed(hours) {
  if (!Number.isFinite(hours) || hours < 0) return 'unknown';
  if (hours < 1) return `${Math.max(1, Math.round(hours * 60))}m`;
  if (hours < 48) return `${hours < 10 ? hours.toFixed(1) : Math.round(hours)}h`;
  return `${(hours / 24).toFixed(1)}d`;
}

/**
 * Normalizes and ranks issue search results to surface low-competition, fresh issues first.
 */
export function rankCandidateIssues(items, { limit = 20, maxPerRepo = 2 } = {}) {
  const list = [];
  const seen = new Set();
  for (const item of items || []) {
    if (item?.pull_request) continue;
    if (Array.isArray(item?.assignees) && item.assignees.length > 0) continue;
    const repo = extractRepoFromItem(item);
    if (!repo) continue;
    const key = `${repo}#${item.number}`;
    if (seen.has(key)) continue;
    seen.add(key);
    list.push({
      repo,
      number: item.number,
      title: item.title || '',
      url: item.html_url || item.url || `https://github.com/${repo}/issues/${item.number}`,
      comments: Number.isFinite(item.comments) ? item.comments : (Array.isArray(item.comments) ? item.comments.length : 0),
      labels: Array.isArray(item.labels) ? item.labels.map((l) => (typeof l === 'string' ? l : l.name)).filter(Boolean) : [],
      createdAt: item.created_at || item.createdAt || '',
      updatedAt: item.updated_at || item.updatedAt || '',
    });
  }
  const repoFrequency = new Map();
  for (const issue of list) {
    repoFrequency.set(issue.repo, (repoFrequency.get(issue.repo) || 0) + 1);
  }
  list.sort((a, b) => {
    if (a.comments !== b.comments) return a.comments - b.comments;
    const fa = repoFrequency.get(a.repo) || 0;
    const fb = repoFrequency.get(b.repo) || 0;
    if (fa !== fb) return fb - fa;
    return String(b.updatedAt).localeCompare(String(a.updatedAt));
  });
  const cap = Number.isFinite(maxPerRepo) && maxPerRepo > 0 ? Math.floor(maxPerRepo) : Infinity;
  const maxItems = Math.max(1, Math.floor(limit));
  const picked = [];
  const usedPerRepo = new Map();
  for (const issue of list) {
    const used = usedPerRepo.get(issue.repo) || 0;
    if (used >= cap) continue;
    usedPerRepo.set(issue.repo, used + 1);
    picked.push(issue);
    if (picked.length >= maxItems) break;
  }
  return picked;
}

export function formatFindReport(issues, mergeSpeeds = new Map()) {
  if (!issues.length) return 'No matching unclaimed issues found. Try a wider --days window or different --label.';
  const lines = [`Found ${issues.length} unclaimed issue${issues.length === 1 ? '' : 's'}:`];
  for (const issue of issues) {
    const speed = mergeSpeeds.has(issue.repo) ? ` · median merge ${formatMergeSpeed(mergeSpeeds.get(issue.repo))}` : '';
    lines.push(`  ${issue.repo}#${issue.number} [c=${issue.comments}${speed}] ${issue.title}`);
    lines.push(`    ${issue.url}`);
  }
  return lines.join('\n');
}

export function parseFailUnder(value) {
  if (!/^[0-9]+$/.test(value) || !Number.isSafeInteger(Number(value))) {
    throw new Error('--fail-under requires a non-negative safe integer');
  }
  return Number(value);
}

export function thresholdExitCode(totalExternal, failUnder = 0) {
  return totalExternal < failUnder ? 1 : 0;
}
