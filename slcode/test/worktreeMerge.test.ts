// worktree 브랜치를 부모에 합치고(mergeWorktree) 부모를 따라잡는다(syncWorktree) — ticket slcode-orchestrate-role-switch, 사용자 결정 2026-12-03.
// wtree merge·sync 의 순서를 slcode 가 직접 한다. 실제 git repo 로 본다
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createWorktree, mergeWorktree, openChildren, syncWorktree, type Worktree } from '../src/worktree.ts';

const GIT_ENV = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...args], { env: GIT_ENV, encoding: 'utf8' }).trim();
const write = (dir: string, file: string, text: string) => fs.writeFileSync(path.join(dir, file), text);
const commit = (dir: string, file: string, text: string, msg = file) => { write(dir, file, text); git(dir, 'add', file); git(dir, 'commit', '-q', '-m', msg); };
const read = (dir: string, file: string) => fs.readFileSync(path.join(dir, file), 'utf8');

/** main 에 README 하나를 커밋한 repo 와, 그 위에서 만든 worktree 하나 */
function setup(t: { after: (f: () => void) => void }): { work: string; wt: Worktree } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'slcode-wtm-'));
  const work = path.join(root, 'repo');
  fs.mkdirSync(work);
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  git(work, 'init', '-q', '-b', 'main');
  commit(work, 'README.md', 'line1\nline2\nline3\n', 'init');
  // 커밋 훅·서명이 도는 git 설정이 시험을 흔들지 않게
  git(work, 'config', 'commit.gpgsign', 'false');
  const prev = process.env;
  process.env = GIT_ENV;
  t.after(() => { process.env = prev; });
  return { work, wt: createWorktree(work, 'feat-x', undefined) };
}

test('squash: 브랜치의 커밋을 하나로 묶어 부모 브랜치에 넣고, 부모가 꺼내진 폴더의 파일도 함께 움직인다. 합칠 것이 없으면 아무것도 하지 않는다', (t) => {
  const { work, wt } = setup(t);
  assert.equal(mergeWorktree(wt, 'squash', 'msg'), 'nothing to merge: feat-x adds no changes to main');
  commit(wt.path, 'a.txt', 'a\n');
  commit(wt.path, 'b.txt', 'b\n');
  assert.throws(() => mergeWorktree(wt, 'squash', ' '), /--squash makes a new commit, so it needs a message after --/);
  assert.match(mergeWorktree(wt, 'squash', 'feat: x'), /^merged feat-x into main as [0-9a-f]{8} \(squash\)$/);
  assert.equal(git(work, 'log', '--format=%s', 'main'), 'feat: x\ninit', '커밋 하나');
  assert.equal(git(work, 'rev-parse', 'main'), git(wt.path, 'rev-parse', 'HEAD'), '브랜치와 부모가 같은 커밋');
  assert.equal(read(work, 'b.txt'), 'b\n', 'main 이 꺼내진 폴더에서 fast-forward');
  assert.equal(mergeWorktree(wt, 'squash', 'again'), 'nothing to merge: feat-x adds no changes to main', '다시 불러도 같은 결과');
});

test('no-ff: 부모 둘짜리 커밋을 만들고 브랜치도 그 커밋으로 — 브랜치를 고쳐 쓰지 않아 자식이 있어도 된다. squash 는 자식이 있으면 거절한다', (t) => {
  const { work, wt } = setup(t);
  commit(wt.path, 'a.txt', 'a\n');
  const a = git(wt.path, 'rev-parse', 'HEAD');
  const kid = createWorktree(wt.path, 'kid', undefined);
  assert.deepEqual(openChildren(wt), ['kid']);
  commit(wt.path, 'b.txt', 'b\n');
  assert.throws(() => mergeWorktree(wt, 'squash', 'x'), /--squash rewrites feat-x, and branches started from it are still open \(kid\) — land or abandon them first\. Nothing was changed/);
  commit(work, 'main.txt', 'm\n'); // main 이 움직였다 — no-ff 는 그 위에 합친다
  assert.match(mergeWorktree(wt, 'no-ff', 'merge feat-x'), /^merged feat-x into main as [0-9a-f]{8} \(no-ff\)$/);
  assert.equal(git(work, 'log', '-1', '--format=%P', 'main').split(' ').length, 2, '부모 둘');
  assert.equal(git(work, 'rev-parse', 'main'), git(wt.path, 'rev-parse', 'HEAD'));
  assert.doesNotThrow(() => git(work, 'merge-base', '--is-ancestor', a, 'feat-x'), '자식이 갈라진 커밋이 브랜치에 그대로 있다');
  assert.equal(read(work, 'b.txt'), 'b\n');
  // 자식을 합치면 공통 조상이 바르게 잡힌다
  commit(kid.path, 'k.txt', 'k\n');
  assert.match(mergeWorktree(kid, 'squash', 'kid work'), /merged kid into feat-x/);
  assert.equal(read(wt.path, 'k.txt'), 'k\n');
});

test('충돌할 것이면 아무것도 바꾸지 않고 거절한다. 커밋하지 않은 변경은 stash 했다가 되돌린다', (t) => {
  const { work, wt } = setup(t);
  commit(wt.path, 'README.md', 'line1\nmine\nline3\n');
  commit(work, 'README.md', 'line1\ntheirs\nline3\n');
  const before = [git(work, 'rev-parse', 'main'), git(wt.path, 'rev-parse', 'HEAD')];
  assert.throws(() => mergeWorktree(wt, 'squash', 'x'), /merging into main would conflict in: README\.md\. Nothing was changed\. Take sync/);
  assert.deepEqual([git(work, 'rev-parse', 'main'), git(wt.path, 'rev-parse', 'HEAD')], before);
  // sync 도 충돌이면 거절
  assert.throws(() => syncWorktree(wt), /merging main would conflict in: README\.md\. Nothing was changed/);
  assert.equal(git(wt.path, 'rev-parse', 'HEAD'), before[1]);
  // 풀고 나면 합친다 — 커밋하지 않은 변경(추적하는 파일 수정·새 파일)은 그대로 남는다
  git(wt.path, 'merge', '-q', 'main', '-X', 'ours', '--no-edit');
  write(wt.path, 'wip.txt', 'wip\n');
  write(wt.path, 'README.md', 'dirty\n');
  assert.match(mergeWorktree(wt, 'squash', 'resolved'), /merged feat-x into main/);
  assert.equal(read(wt.path, 'wip.txt'), 'wip\n');
  assert.equal(read(wt.path, 'README.md'), 'dirty\n');
  assert.equal(git(work, 'show', 'main:README.md'), 'line1\nmine\nline3', '합친 것은 커밋뿐');
  assert.equal(fs.existsSync(path.join(work, 'wip.txt')), false);
});

test('sync: 부모 브랜치를 merge 해 따라잡는다. 이미 따라잡았으면 그렇다고만 한다. 부모 브랜치가 사라졌으면 거절한다', (t) => {
  const { work, wt } = setup(t);
  assert.equal(syncWorktree(wt), 'feat-x is already up to date with main');
  commit(work, 'main.txt', 'm\n');
  commit(wt.path, 'a.txt', 'a\n');
  assert.equal(syncWorktree(wt), 'synced feat-x with main');
  assert.equal(read(wt.path, 'main.txt'), 'm\n');
  assert.equal(syncWorktree(wt), 'feat-x is already up to date with main');
  // squash 는 sync 로 들어온 main 의 커밋을 다시 넣지 않는다
  assert.match(mergeWorktree(wt, 'squash', 'a only'), /merged/);
  assert.equal(git(work, 'show', '--name-only', '--format=', 'main'), 'a.txt');
  git(work, 'branch', '-m', 'main', 'trunk');
  assert.throws(() => syncWorktree(wt), /the parent branch main no longer exists/);
});

test('이름을 주지 않으면 팀원 이름에서 짓는다 — / 는 브랜치에 남기고 폴더만 - 로 (ticket slcode-orchestrate-rules)', (t) => {
  const { work } = setup(t);
  const a = createWorktree(work, undefined, 'feat/Login Fix');
  assert.equal(a.branch, 'feat/login-fix');
  assert.equal(a.path, path.join(`${work}.worktrees`, 'feat-login-fix'));
  assert.equal(git(work, 'config', 'branch.feat/login-fix.slcodeparent'), 'main');
  // 빈 마디와 마디 앞뒤의 구분 글자는 버린다. 같은 이름이 있으면 번호를 붙인다
  assert.equal(createWorktree(work, undefined, '/fix//.x-/').branch, 'fix/x');
  assert.equal(createWorktree(work, undefined, 'feat/login fix').branch, 'feat/login-fix-2');
});
