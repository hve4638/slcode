// 내장 orchestrate 의 3단계 규칙 .slcode/orchestrate/tiered.yaml (ticket slcode-orchestrate-rules, 사용자 결정 2026-12-04) — 읽기·꼴 맞추기·팀원 계획·합치는 방식.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { findTiered, matchName, mergeMode, parseTiered, planTeammate } from '../src/tiered.ts';
import { createWorktree } from '../src/worktree.ts';

const GIT_ENV = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' };
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env: GIT_ENV }).trim();

const RULES = `repos:
  app:
    leader:
      branch: dev/{lane}
      folder: app.{lane}
    worker:
      names: [feat/*, fix/*]
    merge-in:
      main: squash
      dev/*: no-ff
    include: [COMMON.md, 'app.{lane}/CLAUDE.md']
`;

/** ws/.slcode/orchestrate/tiered.yaml 과 그 아래의 repo app(main) — 규칙 글을 주지 않으면 파일을 두지 않는다 */
function setup(t: { after: (f: () => void) => void }, rules?: string) {
  const ws = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'slcode-tiered-'))), app = path.join(ws, 'app');
  t.after(() => fs.rmSync(ws, { recursive: true, force: true }));
  fs.mkdirSync(app);
  git(app, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(app, 'README.md'), 'hi\n');
  git(app, 'add', '-A'); git(app, 'commit', '-q', '-m', 'init');
  const file = path.join(ws, '.slcode', 'orchestrate', 'tiered.yaml');
  if (rules !== undefined) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, rules); }
  const prev = process.env;
  process.env = GIT_ENV;
  t.after(() => { process.env = prev; });
  return { ws, app, file };
}

test('parseTiered: repos 의 키는 파일이 든 .slcode 의 부모 폴더 기준 본 checkout 경로 — leader·worker·merge-in·include 를 읽고 틀린 꼴은 파일 경로와 함께 거절한다', () => {
  const file = '/ws/.slcode/orchestrate/tiered.yaml';
  const t = parseTiered(RULES, file);
  assert.equal(t.root, '/ws');
  assert.deepEqual(t.repos['/ws/app'], { leader: { branch: 'dev/{lane}', folder: 'app.{lane}' }, worker: { names: ['feat/*', 'fix/*'] }, mergeIn: [['main', 'squash'], ['dev/*', 'no-ff']], include: ['COMMON.md', 'app.{lane}/CLAUDE.md'] });
  assert.deepEqual(parseTiered('repos:\n  app: {}\n', file).repos['/ws/app'], { mergeIn: [], include: [] });
  const bad = (text: string, why: RegExp) => assert.throws(() => parseTiered(text, file), (e: Error) => e.message.startsWith(`${file}: `) && why.test(e.message), text);
  bad('- a\n', /must be a mapping with repos/);
  bad('repos: {}\nextra: 1\n', /top level: unknown field 'extra'/);
  bad('repos:\n  app: { copy: [.env] }\n', /repos app: unknown field 'copy'/);
  bad('repos:\n  app: { leader: { branch: dev/x } }\n', /leader: folder must be text/);
  bad('repos:\n  app:\n    leader:\n      branch: dev/{lane}\n      folder: app.{team}\n', /leader: folder uses a \{name\} that branch does not capture/);
  bad('repos:\n  app:\n    include: [docs/{lane}.md]\n', /not valid YAML: .* \(inside \[ \], quote a value that has \{ \}/);
  bad('repos:\n  app: { worker: { names: [] } }\n', /worker names must be a list of text/);
  bad('repos:\n  app: { merge-in: { main: rebase } }\n', /merge-in main: must be squash or no-ff/);
  bad('repos:\n  app: { include: x }\n', /include must be a list of text/);
});

test('matchName: * 는 한 글자 이상, {이름} 은 / 없는 한 글자 이상을 잡는다. 그 밖의 글자는 글자 그대로', () => {
  assert.deepEqual(matchName('feat/*', 'feat/a/b'), {});
  assert.equal(matchName('feat/*', 'feat/'), null);
  assert.equal(matchName('feat/*', 'fix/a'), null);
  assert.deepEqual(matchName('dev/{lane}', 'dev/harness'), { lane: 'harness' });
  assert.equal(matchName('dev/{lane}', 'dev/a/b'), null);
  assert.equal(matchName('v1.x', 'v1ax'), null);
  assert.deepEqual(matchName('main', 'main'), {});
});

test('planTeammate: 파일이나 그 repo 의 항목이 없으면 null — orchestrate 는 2단계 범용 구조 그대로 돈다', (t) => {
  const none = setup(t);
  assert.equal(findTiered(none.app), null);
  assert.equal(planTeammate('worker', none.app, 'anything'), null);
  const other = setup(t, 'repos:\n  elsewhere: {}\n');
  assert.equal(planTeammate('leader', other.app, 'anything'), null);
  assert.equal(planTeammate('worker', other.ws), null, 'git repo 가 아닌 폴더');
  const wt = createWorktree(other.app, 'x', undefined);
  assert.equal(mergeMode('worker', wt), 'squash');
  assert.equal(mergeMode('leader', wt), 'no-ff');
});

test('planTeammate: 층 leader 는 자기 층 폴더에, 그 leader 의 worker 는 leader 옆에. 층 밖의 worker 는 기본 폴더. 이름이 꼴에 맞지 않으면 허용 꼴을 보이며 거절한다', (t) => {
  const { ws, app, file } = setup(t, RULES);
  fs.writeFileSync(path.join(ws, 'COMMON.md'), 'common rules\n');
  fs.mkdirSync(path.join(ws, 'app.alpha'));
  fs.writeFileSync(path.join(ws, 'app.alpha', 'CLAUDE.md'), 'alpha lane rules\n');
  // 층 leader — 이름 dev/alpha 에서 층 alpha 를 잡는다
  const lead = planTeammate('leader', app, 'dev/alpha')!;
  assert.deepEqual(lead, { file, root: path.join(ws, 'app.alpha'), standing: true, instructions: `Contents of ${path.join(ws, 'COMMON.md')}:\n\ncommon rules\n\nContents of ${path.join(ws, 'app.alpha', 'CLAUDE.md')}:\n\nalpha lane rules` });
  assert.throws(() => planTeammate('leader', app, 'feat/x'), new RegExp(`a leader's branch here must be named like dev/\\{lane\\} \\(${file}\\), not 'feat/x'`));
  const lane = createWorktree(app, 'dev/alpha', undefined, lead.root);
  assert.equal(lane.path, path.join(ws, 'app.alpha', 'dev-alpha'));
  assert.equal(fs.existsSync(path.join(ws, 'app.alpha', '.gitignore')), false, '이미 있던 층 폴더에는 .gitignore 를 넣지 않는다');
  // 그 leader 의 worker — leader 옆, 층 지침도 붙는다
  const kid = planTeammate('worker', lane.path, 'feat/y')!;
  assert.equal(kid.root, path.join(ws, 'app.alpha'));
  assert.equal(kid.standing, false);
  assert.match(kid.instructions, /alpha lane rules$/);
  const y = createWorktree(lane.path, 'feat/y', undefined, kid.root);
  assert.equal(y.path, path.join(ws, 'app.alpha', 'feat-y'));
  assert.equal(git(app, 'config', 'branch.feat/y.slcodeparent'), 'dev/alpha');
  assert.throws(() => planTeammate('worker', lane.path, 'wip'), /a worker's branch here must be named like feat\/\*, fix\/\* \(.*\), not 'wip'/);
  // 층 밖(main)의 worker — 기본 폴더, 층 이름이 든 지침은 붙이지 않는다
  const flat = planTeammate('worker', app, 'fix/z')!;
  assert.deepEqual(flat, { file, standing: false, instructions: `Contents of ${path.join(ws, 'COMMON.md')}:\n\ncommon rules` });
  // worktree 가 아닌 팀원 — 층 checkout 에서 일하는 leader 는 층 leader 다. 폴더는 정하지 않는다
  assert.deepEqual([planTeammate('leader', lane.path)!.standing, planTeammate('leader', lane.path)!.root], [true, undefined]);
  assert.equal(planTeammate('leader', app)!.standing, false);
  // 새로 만드는 층 폴더에는 .gitignore 를 넣는다
  const beta = planTeammate('leader', app, 'dev/beta')!;
  assert.equal(beta.instructions, `Contents of ${path.join(ws, 'COMMON.md')}:\n\ncommon rules`, '층 지침 파일이 없는 층에는 그 항목을 붙이지 않는다');
  const fresh = createWorktree(app, 'dev/beta', undefined, beta.root);
  assert.equal(fs.readFileSync(path.join(ws, 'app.beta', '.gitignore'), 'utf8'), '*\n');
  assert.equal(fresh.path, path.join(ws, 'app.beta', 'dev-beta'));
  // 합치는 방식 — 부모 브랜치의 merge-in 이 역할 기본보다 앞선다
  assert.equal(mergeMode('leader', lane), 'squash', 'main 은 squash 만 받는다');
  assert.equal(mergeMode('worker', y), 'no-ff', 'dev/* 는 no-ff');
  // {이름} 없는 항목의 파일이 없으면 거절한다
  fs.rmSync(path.join(ws, 'COMMON.md'));
  assert.throws(() => planTeammate('worker', app, 'fix/q'), /include COMMON\.md points to .*COMMON\.md, which does not exist/);
});
