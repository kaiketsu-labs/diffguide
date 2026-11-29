import assert from 'node:assert/strict';
import test from 'node:test';
import { fileTree, treeOrder } from '../src/core/fileTree.js';
import { buildGuide, parseClaudeAnalysis } from '../src/core/prAnalysis.js';
import type { FileDiff } from '../src/core/unifiedDiff.js';

const paths = ['README.md', 'src/b.ts', 'docs/guide.md', 'src/util/a.ts', 'LICENSE', 'src/a.ts'];

test('lists each folder\'s subfolders before its files, like the file tree', () => {
  assert.deepEqual(treeOrder(fileTree(paths.map((path) => ({ path })))).map((file) => file.path), ['docs/guide.md', 'src/util/a.ts', 'src/a.ts', 'src/b.ts', 'LICENSE', 'README.md']);
});

test('the guide lists files it does not place in the tree\'s order', () => {
  const files = paths.map((path): FileDiff => ({ path, change: 'modified', binary: true, additions: 0, deletions: 0, hunks: [] }));
  const guide = buildGuide(parseClaudeAnalysis({ overview: '', files: [], groups: [] }, [], 'head1', '2026-11-03T00:00:00.000Z'), files);
  assert.deepEqual(guide[0]?.steps.map((step) => step.path), ['docs/guide.md', 'src/util/a.ts', 'src/a.ts', 'src/b.ts', 'LICENSE', 'README.md']);
});
