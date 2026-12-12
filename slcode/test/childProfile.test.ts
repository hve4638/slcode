// 하위 세션(팀원)의 프로필 (ticket profile-child-default, 사용자 2026-12-12) — 프로필마다 정책을 둔다. 리더 프로필에 정책이 없으면 리더의 프로필을 물려받고, 한 프로필로·조건별 규칙(위에서부터 처음 맞는 규칙, fallback)을 고를 수 있다.
// team new --profile 은 정책보다 앞선다. 살아 있는 세션은 가짜 codex(test/fixtures/fake-codex.mjs)로 본다
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFile, type ChildProcess } from 'node:child_process';
import { addProfile, childProfile, getProfile, profileSummary, renameProfile, setChildPolicy, type ChildPolicy } from '../src/profiles.ts';
import { profileMethod } from '../src/profileMethods.ts';
import { connectSession } from '../src/client.ts';
import { sockAlive } from '../src/live.ts';
import { EventLog } from '../src/eventLog.ts';
import { corePaths } from '../src/paths.ts';

const CLI = path.resolve(import.meta.dirname, '..', 'src', 'cli.ts');
const TSX = import.meta.resolve('tsx');
const FAKE = path.resolve(import.meta.dirname, 'fixtures', 'fake-codex.mjs');
const tmp = (p: string) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const readJson = (dir: string) => JSON.parse(fs.readFileSync(path.join(dir, 'agent-plugins', 'config.json'), 'utf8'));
const baseEnv = (dir: string, extra: Record<string, string | undefined> = {}) => ({ ...process.env, SLCODE_DIR: dir, SLCODE_OWNER_GRACE_SECS: '1', SLCODE_CODEX_BIN: `${process.execPath} ${FAKE}`, FAKE_CODEX_MAIL_DONE: '1', SLCODE_SESSION_ID: undefined, SLCODE_PARENT_ID: undefined, SUPERLITE_SOCK: undefined, ...extra });
function cli(dir: string, me: string, args: string[]): Promise<{ code: number; out: string; err: string }> {
  return new Promise((resolve) => {
    execFile(process.execPath, ['--import', TSX, CLI, ...args], { env: baseEnv(dir, { SLCODE_SESSION_ID: me }) }, (e, out, err) => resolve({ code: e ? (e as { code?: number }).code ?? 1 : 0, out, err }));
  });
}

test('정책 고르기: 없으면 리더, 한 프로필로, 조건별 규칙은 위에서부터 처음 맞는 켜진 규칙 — 모델은 이름에 든 글(대소문자 무시), 비운 프로필 자리는 리더', () => {
  const sub = { relation: 'subagent' as const, vendor: 'claude' as const, model: 'claude-haiku-4-5' };
  assert.equal(childProfile(undefined, 'L', sub), 'L', '정책이 없으면 리더');
  assert.equal(childProfile({ mode: 'leader', profile: 'x', rules: [{ profile: 'y' }] }, 'L', sub), 'L', '리더 모드는 남겨 둔 값을 보지 않는다');
  assert.equal(childProfile({ mode: 'profile', profile: 'x' }, 'L', sub), 'x');
  assert.equal(childProfile({ mode: 'profile' }, 'L', sub), 'L');
  const p: ChildPolicy = { mode: 'rules', fallback: 'fb', rules: [
    { profile: 'test', off: true },
    { relation: 'teammate', profile: 'team' },
    { vendor: 'codex', profile: 'cx' },
    { model: 'HAIKU', profile: 'small' },
    { relation: 'subagent' },
  ] };
  assert.equal(childProfile(p, 'L', sub), 'small', '꺼진 조건 없는 규칙은 건너뛴다');
  assert.equal(childProfile(p, 'L', { ...sub, relation: 'teammate' }), 'team');
  assert.equal(childProfile(p, 'L', { relation: 'detached', vendor: 'codex' }), 'cx');
  assert.equal(childProfile(p, 'L', { relation: 'subagent', vendor: 'claude' }), 'L', '모델이 없으면 모델 조건은 맞지 않고, 프로필 없는 규칙은 리더');
  assert.equal(childProfile(p, 'L', { relation: 'detached', vendor: 'claude', model: 'opus' }), 'fb');
  assert.equal(childProfile({ mode: 'rules', rules: [{ profile: 'test' }, { relation: 'subagent', profile: 'x' }] }, 'L', sub), 'test', '조건 없는 규칙을 맨 위에 두면 모두 그리로');
  assert.equal(childProfile({ mode: 'rules' }, 'L', sub), 'L');
});

test('정책 저장: 프로필마다 — 꼴·없는 프로필은 거절하고 바꾸지 않는다, 기본 제공은 고친 값으로 남는다, 리더 모드에 남길 것이 없으면 항목을 지운다, 이름 바꾸기는 정책도 고친다, 화면 요청(profile.setChild)', async () => {
  const dir = tmp('slcode-cp-');
  await addProfile('p1', undefined, dir);
  await addProfile('w', undefined, dir);
  const child = () => getProfile('w', dir)!.child;
  assert.equal(child(), undefined);
  // 기본 제공도 고친다 — 고친 값만 남고, 기본 제공 값(정책 없음)으로 돌리면 항목째 지운다 (ticket builtin-profile-edit)
  assert.deepEqual((await setChildPolicy('default', { mode: 'profile', profile: 'bare' }, dir)).profile.child, { mode: 'profile', profile: 'bare' });
  assert.deepEqual(readJson(dir).profiles.default, { child: { mode: 'profile', profile: 'bare' } });
  await setChildPolicy('default', { mode: 'leader' }, dir);
  assert.equal(readJson(dir).profiles.default, undefined);
  await assert.rejects(setChildPolicy('nope', { mode: 'leader' }, dir), /no profile nope/);
  await assert.rejects(setChildPolicy('w', { mode: 'x' }, dir), /mode/);
  await assert.rejects(setChildPolicy('w', { mode: 'profile', profile: 'nope' }, dir), /no profile nope/);
  await assert.rejects(setChildPolicy('w', { mode: 'rules', rules: [{ relation: 'kid' }] }, dir), /rule 1: relation/);
  await assert.rejects(setChildPolicy('w', { mode: 'rules', rules: [{}, { vendor: 'gpt' }] }, dir), /rule 2: vendor/);
  assert.equal(child(), undefined);

  // 빈 값('')·false 는 남기지 않는다 — 화면이 고르기를 비우면 ''
  const { profile } = await setChildPolicy('w', { mode: 'rules', rules: [{ relation: 'subagent', vendor: '', model: ' haiku ', profile: 'p1', off: false }, { profile: '' }], fallback: 'bare' }, dir);
  const saved = { mode: 'rules', rules: [{ relation: 'subagent', model: 'haiku', profile: 'p1' }, {}], fallback: 'bare' };
  assert.deepEqual(profile.child, saved);
  assert.equal(getProfile('p1', dir)!.child, undefined, '다른 프로필은 그대로');
  assert.match(profileSummary(profile), /하위 세션 조건별 규칙/);
  await setChildPolicy('w', { ...saved, mode: 'leader' }, dir);
  assert.deepEqual(child(), { ...saved, mode: 'leader' }, '모드를 바꿔도 규칙은 남는다');

  await renameProfile('p1', 'p2', dir);
  assert.equal(child()!.rules![0].profile, 'p2');

  await profileMethod(dir, 'profile.setChild', { name: 'w', child: { mode: 'leader' } });
  assert.equal(child(), undefined);
  await assert.rejects(profileMethod(dir, 'profile.setChild', { name: 'w', child: { mode: 'profile', profile: 'p1' } }), (e: { code?: string }) => e.code === 'bad_request');
});

test('팀원 띄우기: 리더 프로필에 정책이 없으면 리더의 프로필, 조건별 규칙은 관계·모델로 고르고, team new --profile 은 정책보다 앞선다', async (t) => {
  const dir = tmp('slcode-cpt-'), work = tmp('slcode-cpw-');
  await addProfile('lead', undefined, dir);
  await addProfile('small', undefined, dir);
  const leader: ChildProcess = spawn(process.execPath, ['--import', TSX, CLI, 'new', work, '--no-web', '--vendor', 'codex', '--mode', 'default', '--profile', 'lead'], { env: baseEnv(dir), stdio: ['ignore', 'pipe', 'ignore'] });
  leader.stdout!.setEncoding('utf8');
  t.after(async () => {
    if (leader.exitCode === null) leader.kill('SIGKILL');
    for (const m of EventLog.list(corePaths(dir).sessionsDir)) {
      const sock = new EventLog(corePaths(dir).sessionsDir, m).sockPath;
      if (!(await sockAlive(sock))) continue;
      try { const c = await connectSession(sock); await c.request('session.close', { id: m.id }).catch(() => {}); c.close(); } catch {}
    }
  });
  await new Promise<void>((resolve) => { let buf = ''; leader.stdout!.on('data', (d: string) => { buf += d; if (buf.includes('\n')) resolve(); }); });
  const lid = EventLog.list(corePaths(dir).sessionsDir)[0].id;
  const profileOf = (id: string) => EventLog.open(corePaths(dir).sessionsDir, id)!.meta.profile;
  const team = async (...args: string[]) => { const r = await cli(dir, lid, ['team', 'new', '--cwd', work, ...args, '--', 'no-call']); assert.equal(r.code, 0, r.err); return r.out.trim(); };

  assert.equal(profileOf(await team('--teammate')), 'lead', '정책이 없으면 리더의 프로필');

  await setChildPolicy('small', { mode: 'profile', profile: 'bare' }, dir);
  assert.equal(profileOf(await team('--teammate')), 'lead', '다른 프로필의 정책은 보지 않는다');
  await setChildPolicy('lead', { mode: 'rules', rules: [{ model: 'haiku', profile: 'small' }, { relation: 'subagent', profile: 'bare' }], fallback: undefined }, dir);
  assert.equal(profileOf(await team('--subagent', '-o', '{"endWithAnswer":false}')), 'bare');
  assert.equal(profileOf(await team('--subagent', '-o', '{"endWithAnswer":false}', '-m', 'openai:gpt-haiku-x')), 'small', '실제로 쓸 모델로 본다');
  assert.equal(profileOf(await team('--detached')), 'lead', '맞는 규칙이 없고 fallback 이 비면 리더');
  assert.equal(profileOf(await team('--subagent', '-o', '{"endWithAnswer":false}', '--profile', 'small')), 'small', '--profile 이 앞선다');

  await setChildPolicy('lead', { mode: 'profile', profile: 'default' }, dir);
  assert.equal(profileOf(await team('--teammate')), undefined, 'default 는 meta 에 남기지 않는다');
});
