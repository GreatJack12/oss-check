import assert from 'node:assert/strict';
import test from 'node:test';
import {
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
  rankCandidateIssues,
  summarizeMergedPrs,
} from '../src/check.js';

const NOW = new Date('2026-12-28T12:00:00Z');

test('getWindowStartDate returns exact UTC date 12 months earlier', () => {
  assert.equal(getWindowStartDate(NOW), '2025-12-28');
  assert.match(buildMergedSearchQuery('GreatJack12', '2025-12-28'), /author:GreatJack12 merged:>=2025-12-28/);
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
