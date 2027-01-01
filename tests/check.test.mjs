import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildDateChunks,
  buildFindIssuesQuery,
  buildMergedSearchQuery,
  computeMedianMergeHours,
  formatApplicationBlurb,
  formatCliReport,
  formatFindReport,
  formatMarkdownSummary,
  formatMergeSpeed,
  getDaysAgoDate,
  getWindowStartDate,
  openExternalPrs,
  parseFailUnder,
  thresholdExitCode,
  rankCandidateIssues,
  searchMergedWindow,
  summarizeMergedPrs,
} from '../src/check.js';

const NOW = new Date('2026-12-28T12:00:00Z');

test('getWindowStartDate returns exact UTC date 12 months earlier', () => {
  assert.equal(getWindowStartDate(NOW), '2025-12-28');
  assert.match(buildMergedSearchQuery('GreatJack12', '2025-12-28'), /author:GreatJack12 merged:>=2025-12-28/);
});

test('date chunks include both endpoints and split leap day exactly once', () => {
  assert.deepEqual(buildDateChunks('2024-02-28', '2024-03-02'), [
    ['2024-02-28', '2024-02-29'],
    ['2024-03-01', '2024-03-02'],
  ]);
  assert.deepEqual(buildDateChunks('2024-02-29', '2024-02-29'), [['2024-02-29', '2024-02-29']]);
  assert.equal(buildMergedSearchQuery('dev', '2024-02-28', '2024-02-29'),
    'is:pr is:merged author:dev merged:2024-02-28..2024-02-29');

  const chunks = buildDateChunks('2023-12-28', '2024-12-28', 12);
  assert.equal(chunks.length, 12);
  let next = Date.parse('2023-12-28');
  for (const [from, to] of chunks) {
    assert.equal(Date.parse(from), next);
    assert.ok(from <= to);
    next = Date.parse(to) + 86_400_000;
  }
  assert.equal(next, Date.parse('2024-12-29'));
  assert.throws(() => buildDateChunks('2024-03-01', '2024-02-29'), RangeError);
  assert.throws(() => buildDateChunks('2024-02-28', '2024-02-29', 0), RangeError);
});

test('only capped windows split again, and the summary counts overlapping PRs once', async () => {
  const pr = (number) => ({ number, repository: { nameWithOwner: 'org/repo' } });
  const calls = [];
  const result = await searchMergedWindow('2024-02-28', '2024-03-02', async (from, to) => {
    calls.push([from, to]);
    const capped = from === '2024-02-28' && from !== to;
    const items = from === to ? [pr(from.endsWith('28') ? 1 : 2)] : [pr(2), pr(3)];
    return { items, totalCount: items.length, truncated: capped };
  });
  assert.deepEqual(calls, [
    ['2024-02-28', '2024-03-02'], ['2024-02-28', '2024-02-29'],
    ['2024-02-28', '2024-02-28'], ['2024-02-29', '2024-02-29'], ['2024-03-01', '2024-03-02'],
  ]);
  const summary = summarizeMergedPrs(result.items, 'dev', result);
  assert.equal(summary.totalExternal, 3);
  assert.equal(summary.truncated, false);
});

test('a single capped day retains the warning and a complete search needs no retry', async () => {
  for (const truncated of [true, false]) {
    const response = { items: [], totalCount: truncated ? 1200 : 0, truncated };
    let calls = 0;
    const result = await searchMergedWindow('2026-01-01', truncated ? '2026-01-01' : '2026-12-31', async () => {
      calls++;
      return response;
    });
    assert.equal(calls, 1);
    assert.deepEqual(result, response);
  }
});

test('a shortfall after splitting a capped window keeps the warning', async () => {
  const result = await searchMergedWindow('2024-02-28', '2024-02-29', async (from, to) => ({
    items: [], totalCount: from === to ? 0 : 1100, truncated: from !== to,
  }));
  assert.equal(result.totalCount, 1100);
  assert.equal(result.truncated, true);
});

test('summarizeMergedPrs excludes own repos case-insensitively and deduplicates', () => {
  const items = [
    { number: 1, title: 'own', repository_url: 'https://api.github.com/repos/greatjack12/slim-ctx', closed_at: '2026-12-20T00:00:00Z' },
    { number: 2, title: 'fix a', repository_url: 'https://api.github.com/repos/org1/alpha', closed_at: '2026-12-21T00:00:00Z' },
    { number: 2, title: 'fix a dup', repository_url: 'https://api.github.com/repos/org1/alpha', closed_at: '2026-12-21T00:00:00Z' },
    { number: 3, title: 'fix b', repository_url: 'https://api.github.com/repos/org2/beta', closed_at: '2026-06-10T00:00:00Z' },
  ];
  const s = summarizeMergedPrs(items, 'GreatJack12', { now: NOW, target: 100 });
  assert.equal(s.totalExternal, 2);
  assert.equal(s.ownSkipped, 1);
  assert.equal(s.uniqueRepos, 2);
  assert.equal(s.uniqueOwners, 2);
  assert.equal(s.remaining, 98);
  assert.equal(s.eligible, false);
  assert.equal(s.monthly.length, 12);
  assert.equal(s.monthly.find((m) => m.month === '2026-12').count, 1);
  assert.equal(s.monthly.find((m) => m.month === '2026-06').count, 1);
});

test('summarizeMergedPrs marks 100 as eligible and 99 as pending, plus formats outputs', () => {
  const make = (n) =>
    Array.from({ length: n }, (_, i) => ({
      number: i + 1,
      title: `PR ${i + 1}`,
      repository: { nameWithOwner: `owner${i % 4}/repo${i % 5}` },
      closedAt: '2026-11-15T00:00:00Z',
    }));

  const s99 = summarizeMergedPrs(make(99), 'dev', { now: NOW });
  assert.equal(s99.eligible, false);
  assert.equal(s99.remaining, 1);

  const s100 = summarizeMergedPrs(make(100), 'dev', { now: NOW });
  assert.equal(s100.eligible, true);
  assert.equal(s100.remaining, 0);

  const blurb = formatApplicationBlurb(s100);
  assert.match(blurb, /100 merged pull requests/);
  assert.match(blurb, /20 external repositories/);

  const md = formatMarkdownSummary(s100);
  assert.match(md, /Meets threshold \(100\/100\)/);

  const cli = formatCliReport(s100, [{ repo: 'org/x', number: 7, title: 'Fix bug', mergeStateStatus: 'DIRTY' }]);
  assert.match(cli, /ELIGIBLE/);
  assert.match(cli, /org\/x#7 \[CONFLICT\] Fix bug/);
});

test('open PRs use one status lookup for external IDs and preserve the search order', () => {
  const pr = (id, repo) => ({ id, repository: { nameWithOwner: repo }, number: 7, title: id, url: id });
  const items = [pr('a', 'org/a'), pr('own', 'DEV/private'), pr('b', 'org/b'), pr('c', 'other/c')];
  const calls = [];
  const open = openExternalPrs(items, 'dev', (ids) => {
    calls.push(ids);
    return [
      { id: 'c', reviewDecision: null, mergeStateStatus: 'CLEAN' },
      null,
      { id: 'a', reviewDecision: 'CHANGES_REQUESTED', mergeStateStatus: 'DIRTY' },
    ];
  });
  assert.deepEqual(calls, [['a', 'b', 'c']]);
  assert.deepEqual(open, [
    { repo: 'org/a', number: 7, title: 'a', url: 'a', reviewDecision: 'CHANGES_REQUESTED', mergeStateStatus: 'DIRTY' },
    { repo: 'org/b', number: 7, title: 'b', url: 'b' },
    { repo: 'other/c', number: 7, title: 'c', url: 'c', reviewDecision: null, mergeStateStatus: 'CLEAN' },
  ]);
});

test('open PRs keep the basic fields on REST or when the status lookup fails', () => {
  const pr = { number: 7, title: 'Fix', html_url: 'https://github.com/org/x/pull/7' };
  const rest = { ...pr, repository_url: 'https://api.github.com/repos/org/x' };
  const gh = { id: 'a', repository: { nameWithOwner: 'org/x' }, number: 7, title: 'Fix', url: pr.html_url };
  const expected = [{ repo: 'org/x', number: 7, title: 'Fix', url: pr.html_url }];
  assert.deepEqual(openExternalPrs([rest], 'dev'), expected);
  assert.deepEqual(openExternalPrs([gh], 'dev', () => null), expected);
  assert.deepEqual(openExternalPrs([gh], 'ORG', assert.fail), []);
});

test('the CLI shows review, conflict and unstable CI flags, including combinations', () => {
  const summary = summarizeMergedPrs([], 'dev', { now: NOW });
  const pr = { repo: 'org/x', title: 'Fix' };
  const report = formatCliReport(summary, [
    { ...pr, number: 1, reviewDecision: 'CHANGES_REQUESTED' },
    { ...pr, number: 2, mergeStateStatus: 'DIRTY' },
    { ...pr, number: 3, mergeStateStatus: 'UNSTABLE' },
    { ...pr, number: 4, reviewDecision: 'CHANGES_REQUESTED', mergeStateStatus: 'DIRTY' },
    { ...pr, number: 5, reviewDecision: 'CHANGES_REQUESTED', mergeStateStatus: 'UNSTABLE' },
    { ...pr, number: 6, reviewDecision: 'APPROVED', mergeStateStatus: 'CLEAN' },
  ]);
  assert.deepEqual(report.split('\n').filter((line) => line.startsWith('  org/x#')), [
    '  org/x#1 [CHANGES_REQUESTED] Fix',
    '  org/x#2 [CONFLICT] Fix',
    '  org/x#3 [CI_UNSTABLE] Fix',
    '  org/x#4 [CHANGES_REQUESTED, CONFLICT] Fix',
    '  org/x#5 [CHANGES_REQUESTED, CI_UNSTABLE] Fix',
    '  org/x#6 Fix',
  ]);
});

test('summarizeMergedPrs flags truncated search results', () => {
  const items = [{ number: 1, repository_url: 'https://api.github.com/repos/a/b', closed_at: '2026-12-01T00:00:00Z' }];
  const s = summarizeMergedPrs(items, 'dev', { now: NOW, totalCount: 450 });
  assert.equal(s.truncated, true);
  assert.equal(s.searchTotal, 450);
});

test('buildFindIssuesQuery, rankCandidateIssues, and merge speed helpers work cleanly', () => {
  assert.equal(getDaysAgoDate(14, NOW), '2026-12-14');
  const q = buildFindIssuesQuery({ label: 'good first issue', language: 'javascript', sinceDate: '2026-12-14', maxComments: 2 });
  assert.equal(q, 'is:issue is:open no:assignee label:"good first issue" comments:0..2 created:>=2026-12-14 language:javascript');

  const items = [
    { number: 1, title: 'assigned', assignees: [{ login: 'someone' }], comments: 0, repository_url: 'https://api.github.com/repos/a/b', updated_at: '2026-12-27T00:00:00Z' },
    { number: 2, title: 'is a pr', pull_request: {}, comments: 0, repository_url: 'https://api.github.com/repos/a/b', updated_at: '2026-12-27T00:00:00Z' },
    { number: 3, title: 'older 2c', comments: 2, repository_url: 'https://api.github.com/repos/c/d', updated_at: '2026-12-27T00:00:00Z' },
    { number: 4, title: 'fresh 0c', comments: 0, repository_url: 'https://api.github.com/repos/e/f', updated_at: '2026-12-28T00:00:00Z' },
    { number: 5, title: 'dup repo 2', comments: 0, repository_url: 'https://api.github.com/repos/e/f', updated_at: '2026-12-28T00:00:00Z' },
    { number: 6, title: 'dup repo 3 capped', comments: 0, repository_url: 'https://api.github.com/repos/e/f', updated_at: '2026-12-28T00:00:00Z' },
  ];
  const ranked = rankCandidateIssues(items, { limit: 10 });
  assert.equal(ranked.length, 3);
  assert.equal(ranked[0].title, 'fresh 0c');
  assert.equal(ranked[2].title, 'older 2c');

  const median = computeMedianMergeHours([
    { created_at: '2026-12-28T00:00:00Z', merged_at: '2026-12-28T01:00:00Z' },
    { created_at: '2026-12-28T00:00:00Z', merged_at: '2026-12-28T02:00:00Z' },
    { created_at: '2026-12-28T00:00:00Z', merged_at: '2026-12-28T06:00:00Z' },
  ]);
  assert.equal(median, 2);
  assert.equal(formatMergeSpeed(0.5), '30m');
  assert.equal(formatMergeSpeed(2), '2.0h');
  assert.equal(formatMergeSpeed(72), '3.0d');

  const report = formatFindReport(ranked, new Map([['e/f', 2]]));
  assert.match(report, /e\/f#4 \[c=0 · median merge 2\.0h\] fresh 0c/);
});

test('fail-under only fails below the threshold', () => {
  assert.equal(thresholdExitCode(0), 0);
  assert.equal(thresholdExitCode(0, parseFailUnder('0')), 0);
  assert.equal(thresholdExitCode(9, 10), 1);
  assert.equal(thresholdExitCode(10, 10), 0);
  assert.equal(thresholdExitCode(11, 10), 0);
});

test('fail-under rejects missing, malformed and unsafe values', () => {
  for (const value of [undefined, '', ' ', '-1', '1.5', '5x', '1e2', '--json', '9007199254740992']) {
    assert.throws(() => parseFailUnder(value), /--fail-under/);
  }
});
