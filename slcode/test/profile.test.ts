// 세션 시작 프로필 (profiles.ts, ticket slcode-session-profile, 사용자 결정 2026-10-28) — 기본 제공 default·bare, 사용자 프로필 add·set·remove,
// 플러그인 싣기와 설정 층(기본 설정 < 프로필 < 세션), Claude 로드 설정(settingSources·claudeMdExcludes·skills), CLI --profile.
// 살아 있는 세션은 가짜 codex(test/fixtures/fake-codex.mjs)로 본다 — Codex 는 플러그인 선택만 따르고 Claude 쪽 로드 설정은 없다고 알린다
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { addPlugin, agentPaths, removePlugin, currentBuilds, loadSessionPlugins, readConfig, reloadSessionPlugins, setPlugin } from 'slcode-plugin/agentPlugins';
import { addProfile, BUILTIN_PROFILES, builtinEdits, claudeLoad, getProfile, listProfiles, loadSpec, profileSummary, removeProfile, renameProfile, resetProfile, sessionProfile, setProfile } from '../src/profiles.ts';
import { profileMethod, type ProfileMethod } from '../src/profileMethods.ts';
import { unitOptions } from '../src/units.ts';
import { EventLog, type SessionMeta } from '../src/eventLog.ts';
import { TEAM_PRESETS } from '../src/protocol.ts';
import { corePaths } from '../src/paths.ts';

const tmp = (p: string) => fs.mkdtempSync(path.join(os.tmpdir(), `slcode-pf-${p}-`));
function write(root: string, files: Record<string, string>) {
  for (const [rel, body] of Object.entries(files)) { const f = path.join(root, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, body); }
}
/** part 셋(필수 base, 기본 꺼짐 ponytail)·옵션 하나를 가진 플러그인 원본 */
function source(name: string): string {
  const src = tmp('src');
  write(src, {
    'slcode-plugin.json': JSON.stringify({ name, version: '1.0.0', options: { proactive: { type: 'boolean', default: false } }, parts: { base: { required: true }, ponytail: { default: false } } }),
    [`base/skills/${name}-hello/SKILL.md`]: '---\ndescription: hi\n---\nHi',
    'base/instructions/base.md': `${name} base.`,
    'ponytail/instructions/p.md': `${name} ponytail.`,
    'ponytail/skills/ponytail/SKILL.md': '---\ndescription: p\n---\nP',
  });
  return src;
}
async function installed() {
  const dir = tmp('state');
  await addPlugin(source('core'), dir);
  await addPlugin(source('sfa'), dir);
  return dir;
}

test('기본 제공: default 는 slcode 추천(Claude 설정 읽지 않음, 겹치는 Claude 도구 끔), bare 는 slcode 요소 없음 — 이름 바꾸기·지우기는 못 하고, 없는 이름(옛 minimal 포함)은 default 로 띄우며 원래 이름을 알린다', async () => {
  const dir = tmp('state');
  assert.deepEqual(listProfiles(dir).map((r) => [r.name, r.builtin]), [['default', true], ['bare', true]]);
  const def = getProfile('default', dir)!, bare = getProfile('bare', dir)!;
  assert.equal(def.rest, true);
  assert.deepEqual(loadSpec(def.units), { user: false, project: false, userMd: false, builtinSkills: false, autoContextFiles: true, contextFiles: 'claude-first' },
    'Claude 사용자·프로젝트 설정은 읽지 않고(사용자 2026-12-11), 프로젝트 지침 파일만 slcode 가 Claude Code 규칙으로 싣는다 (사용자 2026-12-12)');
  const d = unitOptions(def.units!, true);
  assert.deepEqual([d.disallow, d.env, d.sections, d.tools, d.pin], [['Agent', 'ListAgents', 'SendMessage', 'EnterWorktree', 'ExitWorktree', 'Edit', 'Write', 'NotebookEdit', 'ScheduleWakeup', 'EnterPlanMode', 'ExitPlanMode', 'ReportFindings', 'DesignSync', 'RemoteTrigger'],
    { CLAUDE_CODE_DISABLE_WORKFLOWS: '1', CLAUDE_CODE_DISABLE_FEATURE_FLAGS: '1' }, [], true, true]);
  assert.deepEqual(d.settings, { attribution: false, skillOverrides: Object.fromEntries(['update-config', 'fewer-permission-prompts', 'init', 'run-skill-generator', 'keybindings-help', 'plugin-authoring', 'doctor', 'design', 'design-sync', 'batch'].map((s) => [s, 'off'])) },
    '커밋 표기 안내와 slcode 에 맞지 않는 내장 스킬을 끈다 (사용자 2026-12-12)');
  // bare — 플러그인 없음, Claude 설정은 그대로 읽고, auto memory 끄기 env 는 지워 설정에 맡긴다. slcode 절·도구·고정 없음
  assert.equal(bare.rest, false);
  assert.deepEqual(loadSpec(bare.units), { user: true, project: true, userMd: true, builtinSkills: true, autoContextFiles: false, contextFiles: null }, '지침 파일은 Claude Code 에 맡긴다');
  const b = unitOptions(bare.units!, true);
  assert.deepEqual([b.disallow, b.env, b.settings, b.sections.length, b.tools, b.pin], [[], { CLAUDE_CODE_DISABLE_AUTO_MEMORY: null }, {}, 6, false, false]);
  assert.deepEqual(unitOptions(bare.units!, false).env, {}, 'Codex 는 claude.* 를 받지 않는다');
  await assert.rejects(addProfile('bare', 'default', dir), /built-in/);
  await assert.rejects(removeProfile('default', dir), /built-in/);
  assert.deepEqual(sessionProfile(undefined, dir).name, 'default');
  const gone = sessionProfile('basic', dir);
  assert.equal(gone.name, 'default');
  assert.equal(gone.missing, 'basic');
  assert.deepEqual([sessionProfile('minimal', dir).name, sessionProfile('minimal', dir).missing], ['default', 'minimal'], '없앤 minimal 은 잇지 않는다 (0.x 구판 호환 없음)');
});

test('사용자 프로필: from 의 값으로 시작하고, set 은 플러그인 on·part·옵션·other-plugins·claude 키를 바꾼다. 하나라도 틀리면 아무것도 바꾸지 않는다', async () => {
  const dir = await installed();
  await addProfile('basic', 'bare', dir);
  await assert.rejects(addProfile('basic', 'default', dir), /already exists/);
  await assert.rejects(addProfile('x', 'nope', dir), /no profile nope/);
  await assert.rejects(addProfile('../x', 'default', dir), /must match/);
  const r = await setProfile('basic', ['core=on', 'core.ponytail=on', 'core.proactive=true', 'claude.project=on', 'claude.context-files=agents-first', 'claude.git=off', 'claude.tool:WebFetch=off', 'slcode.display=off'], dir);
  assert.deepEqual(r.profile.plugins, { core: { on: true, parts: { ponytail: true }, options: { proactive: true } } });
  assert.equal(r.profile.rest, false);
  // 항목 키 (사용자 2026-12-02) — claude.<키> 는 kebab 으로도, 줄 하나가 항목인 것과 slcode 절도
  const BARE = getProfile('bare', dir)!.units!;
  assert.deepEqual(r.profile.units, { ...BARE, 'claude.project': true, 'claude.contextFiles': 'agents-first', 'claude.git': false, 'claude.tool:WebFetch': false, 'slcode.display': false });
  assert.deepEqual(loadSpec(r.profile.units), { user: true, project: true, userMd: true, builtinSkills: true, autoContextFiles: false, contextFiles: 'agents-first' });
  const { 'slcode.display': _, ...rest } = BARE;
  assert.deepEqual((await setProfile('basic', [], dir, ['claude.git', 'claude.tool:WebFetch', 'slcode.display'])).profile.units, { ...rest, 'claude.project': true, 'claude.contextFiles': 'agents-first' }, 'unset 은 키를 지운다 — 그 항목의 기본(켬)으로');
  for (const bad of [['core.base=off'], ['nope=on'], ['core=maybe'], ['claude.user=yes'], ['core.proactive=1'], ['claude.nope=off'], ['claude.skillDesc:pdf=off'], ['claude.project-md=off'], ['claude.context-files=on'], ['claude.git=claude-first']]) {
    await assert.rejects(setProfile('basic', ['other-plugins=on', ...bad], dir), undefined, bad[0]);
  }
  // 없앤 claude.skillDesc:(설명만 빼기, 사용자 2026-12-10)가 config.json 에 남아 있으면 지우지 않고 싣지 않는다
  assert.deepEqual(unitOptions({ 'claude.skillDesc:pdf': false, 'claude.skill:x': false }, true).settings, { skillOverrides: { x: 'off' } });
  assert.equal(getProfile('basic', dir)!.rest, false, '틀린 set 은 앞의 값도 남기지 않는다');
  assert.deepEqual(Object.keys(readConfig(agentPaths(dir)).profiles!), ['basic'], 'config.json 의 profiles 에 남는다');
  assert.deepEqual(await removeProfile('basic', dir), { name: 'basic', removed: true });
  assert.deepEqual(await removeProfile('basic', dir), { name: 'basic', removed: false });
});

test('세션에 싣기: 프로필이 싣는 플러그인만, 설정 값은 기본 설정 < 프로필 < 세션. 나열하지 않은 플러그인은 other-plugins 를 따른다', async () => {
  const dir = await installed();
  const env = { HOME: '/h', CLAUDE_CONFIG_DIR: '/cfg' };
  const names = (s: { loaded: { name: string }[] }) => s.loaded.map((l) => l.name);
  assert.deepEqual(names(loadSessionPlugins(tmp('s'), env, {}, dir, 'claude', getProfile('default', dir)!)), ['core', 'sfa']);
  const bare = loadSessionPlugins(tmp('s'), env, {}, dir, 'claude', getProfile('bare', dir)!);
  assert.deepEqual([bare.plugins, bare.append], [[], '']);
  await addProfile('basic', 'bare', dir);
  await setProfile('basic', ['core=on', 'core.ponytail=on'], dir);
  await setPlugin('core', ['proactive=true'], dir); // 기본 설정 — 프로필이 정하지 않은 값은 그대로
  const basic = loadSessionPlugins(tmp('s'), env, {}, dir, 'claude', getProfile('basic', dir)!);
  assert.deepEqual(names(basic), ['core']);
  assert.equal(basic.loaded[0].values, 'opt.proactive=true,part.base=1,part.ponytail=1');
  assert.match(basic.append, /core ponytail\./);
  const withSession = loadSessionPlugins(tmp('s'), env, { core: { parts: { ponytail: false } } }, dir, 'claude', getProfile('basic', dir)!);
  assert.equal(withSession.loaded[0].values, 'opt.proactive=true,part.base=1,part.ponytail=0', '세션 값이 프로필 위');
  await setProfile('basic', ['other-plugins=on', 'core=off'], dir);
  assert.deepEqual(names(loadSessionPlugins(tmp('s'), env, {}, dir, 'claude', getProfile('basic', dir)!)), ['sfa']);
});

test('다시 싣기·지금 빌드: 지금 프로필을 따른다 — 빠진 플러그인은 링크를 떼고, 새로 설치해도 프로필이 싣지 않으면 새 세션부터로 알리지 않는다', async () => {
  const dir = tmp('state');
  await addPlugin(source('core'), dir);
  await addProfile('basic', 'bare', dir);
  await setProfile('basic', ['core=on'], dir);
  const sdir = tmp('s'), env = { HOME: '/h' };
  const s = loadSessionPlugins(sdir, env, {}, dir, 'claude', getProfile('basic', dir)!);
  await addPlugin(source('sfa'), dir);
  assert.deepEqual(Object.keys(currentBuilds({}, dir, 'claude', getProfile('basic', dir)!)), ['core']);
  assert.deepEqual(reloadSessionPlugins(sdir, s.loaded, env, {}, dir, 'claude', getProfile('basic', dir)!).later, []);
  await setProfile('basic', ['core.ponytail=on'], dir);
  assert.notEqual(currentBuilds({}, dir, 'claude', getProfile('basic', dir)!).core, s.loaded[0].build, '프로필 값이 바뀌면 다시 실을 것이 있다');
  await setProfile('basic', ['core=off'], dir);
  const r = reloadSessionPlugins(sdir, s.loaded, env, {}, dir, 'claude', getProfile('basic', dir)!);
  assert.deepEqual(r.removed, ['core']);
  assert.ok(!fs.existsSync(path.join(sdir, 'agent-plugins/core')));
});

test('Claude 로드: 출처는 settingSources 로, CLAUDE.md 만 끄면 claudeMdExcludes 로(사용자 설정 폴더 안은 프로젝트 쪽에서 빼지 않는다), 내장 skill 을 숨기면 허용 목록', () => {
  const home = tmp('home'), cfg = path.join(home, '.claude'), cwd = path.join(home, 'proj');
  write(home, { '.claude/skills/mine/SKILL.md': 'x', 'proj/.claude/skills/projs/SKILL.md': 'x' });
  const plug = tmp('plug');
  write(plug, { 'skills/hello/SKILL.md': 'x' });
  const env = { HOME: home };
  const def = loadSpec(BUILTIN_PROFILES.default.units);
  assert.deepEqual(claudeLoad(def, cwd, env, []).skills, []);
  assert.deepEqual(claudeLoad(def, cwd, env, [{ name: 'core', path: plug }]).skills, ['core:hello']);
  const all = { user: true, project: true, userMd: true, builtinSkills: true, autoContextFiles: false, contextFiles: null };
  assert.deepEqual(claudeLoad(all, cwd, env, []), { settingSources: ['user', 'project', 'local'], claudeMdExcludes: [], skills: null, env: {}, pluginsOff: [], instructions: '', files: [], extra: { files: [], text: '', report: [] } });
  assert.deepEqual(claudeLoad({ ...all, user: false, project: false, userMd: false, builtinSkills: false }, cwd, env, [{ name: 'core', path: plug }]),
    { settingSources: [], claudeMdExcludes: [], skills: ['core:hello'], env: { ENABLE_CLAUDEAI_MCP_SERVERS: 'false' }, pluginsOff: [], instructions: '', files: [], extra: { files: [], text: '', report: [] } }, '설정을 모두 끈 꼴 — slcode 플러그인 skill 만, claude.ai 커넥터도 끈다');
  assert.deepEqual(claudeLoad({ ...all, builtinSkills: false }, cwd, env, []).skills, ['mine', 'projs'], '켠 출처의 skill 은 허용 목록에 남긴다');
  assert.deepEqual(claudeLoad({ ...all, userMd: false }, cwd, env, []).claudeMdExcludes, [path.join(cfg, 'CLAUDE.md'), path.join(cfg, 'rules/**')]);
  // 지침 파일 삽입에 값이 있으면 Claude Code 의 프로젝트 지침 파일 읽기를 막는다 — slcode 가 싣는다 (ticket profile-default-trim). .claude/rules 는 빼지 않는다
  const proj = claudeLoad({ ...all, contextFiles: 'off' }, cwd, env, []).claudeMdExcludes;
  for (const f of [path.join(cwd, 'CLAUDE.md'), path.join(cwd, '**/CLAUDE.md'), path.join(cwd, '**/AGENTS.md'), path.join(cwd, '.claude/AGENTS.md'), path.join(home, 'CLAUDE.md'), path.join(home, 'AGENTS.md'), '/CLAUDE.md']) assert.ok(proj.includes(f), f);
  assert.ok(!proj.includes(path.join(cfg, 'CLAUDE.md')), '조상(HOME)의 .claude 는 사용자 설정 폴더 — 프로젝트 쪽에서 빼지 않는다');
  assert.ok(!proj.some((f) => f.includes('rules')), 'rules 는 Claude Code 가 그대로 싣는다');
  assert.deepEqual(claudeLoad({ ...all, project: false, contextFiles: 'off' }, cwd, env, []).claudeMdExcludes, [], '꺼진 출처의 지침 파일은 settingSources 가 이미 뺀다');
});

// ---- CLI
const CLI = path.resolve(import.meta.dirname, '..', 'src', 'cli.ts');
const TSX = import.meta.resolve('tsx');
const FAKE = path.resolve(import.meta.dirname, 'fixtures', 'fake-codex.mjs');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
type Out = { code: number; stdout: string; stderr: string };
const baseEnv = (dir: string): NodeJS.ProcessEnv => ({ ...process.env, SLCODE_DIR: dir, SLCODE_GRACE_SECS: '1', SLCODE_SESSION_ID: undefined, SUPERLITE_SOCK: undefined, SLCODE_CODEX_BIN: `${process.execPath} ${FAKE}` });
function run(dir: string, args: string[], env: NodeJS.ProcessEnv = {}): Promise<Out> {
  return new Promise((resolve) => execFile(process.execPath, ['--import', TSX, CLI, ...args], { env: { ...baseEnv(dir), ...env } }, (e, stdout, stderr) => resolve({ code: (e as { code?: number } | null)?.code ?? 0, stdout, stderr })));
}

test('CLI: profile add·set·list, new --profile 은 없는 이름을 열기 전에 거절하고 카드로 넘기며, 이어받는 세션에는 거절한다', async () => {
  const dir = await installed();
  assert.equal((await run(dir, ['profile', 'add', 'basic', '--from', 'bare'])).code, 0);
  const set = await run(dir, ['profile', 'set', 'basic', 'core=on', 'claude.user=off', 'claude.builtin-skills=off']);
  assert.equal(set.code, 0, set.stderr);
  assert.match(set.stdout, /^basic\n  plugins  core\n  claude   user off · project on · builtin skills hidden\n  items    claude\.memory=on slcode\.display=off /m);
  const list = await run(dir, ['profile', 'list']);
  assert.match(list.stdout, /^default \(built-in\)\n  plugins  all\n  claude   user off · project off · instruction files claude-first · builtin skills hidden\n  items    claude\.agent=off claude\.workflow=off /m);
  assert.match(list.stdout, /^bare \(built-in\)\n  plugins  none\n  claude   user on · project on · builtin skills shown\n/m);
  const nope = await run(dir, ['new', '.', '--profile', 'nope']);
  assert.equal(nope.code, 2);
  assert.match(nope.stderr, /no profile 'nope' \(default\|bare\|basic\)/);
  // 카드로 — 가짜 superlite 심이 받은 인자
  const bin = tmp('shim'), calls = path.join(bin, 'calls');
  fs.writeFileSync(path.join(bin, 'superlite'), `#!/bin/sh\nprintf '%s\\n' "$*" >> '${calls}'\necho s-card-1\n`, { mode: 0o755 });
  const card = await run(dir, ['new', os.tmpdir(), '--profile', 'basic'], { SUPERLITE_SOCK: '/tmp/fake.sock', SLCODE_ISOLATE: undefined, PATH: `${bin}:${process.env.PATH}` });
  assert.equal(card.code, 0, card.stderr);
  assert.match(fs.readFileSync(calls, 'utf8'), /^slcode\.new --cwd \S+ --profile basic$/m);
  const resume = await run(dir, ['resume', 'abc', '--profile', 'bare']);
  assert.equal(resume.code, 2);
  assert.match(resume.stderr, /--profile is only for a new session/);
});

test('CLI: Codex 세션은 프로필 이름을 남기고 플러그인과 slcode 지침 설정을 따른다고 알린다 — default 는 meta 에 남기지 않는다', async () => {
  const dir = tmp('state');
  async function session(title: string, profile?: string) {
    const child = spawn(process.execPath, ['--import', TSX, CLI, 'new', os.tmpdir(), '--no-web', '--vendor', 'codex', '--title', title, ...(profile ? ['--profile', profile] : [])], { env: baseEnv(dir), stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout!.setEncoding('utf8'); child.stdout!.on('data', (d: string) => { out += d; });
    const t0 = Date.now(); while (!out.includes('\n') && child.exitCode === null && Date.now() - t0 < 15000) await sleep(50);
    const meta = EventLog.list(corePaths(dir).sessionsDir).find((m) => m.title === title)!;
    let evs: { kind: string; message?: string; source?: string }[] = [];
    for (let i = 0; i < 50 && !evs.some((e) => e.kind === 'error' || e.kind === 'session.ready'); i++) {
      await sleep(100);
      evs = (await run(dir, ['log', meta.id, '--json'])).stdout.trim().split('\n').filter(Boolean).map((l) => JSON.parse(l).ev);
    }
    child.kill('SIGINT');
    await new Promise((r) => child.on('exit', r));
    return { meta, evs, notices: evs.filter((e) => e.kind === 'error').map((e) => e.message ?? '') };
  }
  const bare = await session('pf-bare', 'bare');
  assert.equal(bare.meta.profile, 'bare');
  assert.ok(bare.notices.some((m) => /Codex 세션은 프로필\(bare\)의 플러그인과 slcode 지침 설정을 따릅니다/.test(m)), JSON.stringify(bare.notices));
  // 연 표지(ticket slcode-session-open-notice) — 새 세션은 startup, 기동 때의 알림보다 먼저
  const opened = bare.evs.findIndex((e) => e.kind === 'session.opened');
  assert.equal(bare.evs[opened]?.source, 'startup', JSON.stringify(bare.evs));
  assert.ok(opened < bare.evs.findIndex((e) => e.kind === 'error'));
  const def = await session('pf-default', 'default');
  assert.equal(def.meta.profile, undefined);
  assert.ok(!def.notices.some((m) => /프로필/.test(m)));
});

test('시작 화면(동사 없는 slcode): 카드용 html 은 css·모듈을 넣은 한 장; 웹은 고를 때까지 세션을 띄우지 않고, 그 폴더·모든 폴더의 세션을 마지막 활동 순으로 보이며, 새 세션은 첫 메시지 전에 시작 화면으로 돌아가면 지워진다 (사용자 2026-10-30)', async (t) => {
  const dir = await installed();
  const work = fs.realpathSync(tmp('work')), other = fs.realpathSync(tmp('other'));
  const stored = (id: string, cwd: string, closedAt: number, more: Partial<SessionMeta> = {}) => EventLog.create(corePaths(dir).sessionsDir, { id, vendor: 'codex', cwd, title: id, vendorSessionId: null, createdAt: 1, permissionMode: null, raw: false, closedAt, ...more }).close();
  // 새 세션은 그 폴더에서 마지막으로 만든 세션의 프로필로 시작한다 — 다른 폴더·서브에이전트의 것은 따르지 않는다 (ticket profile-start-friction)
  await addProfile('lite', 'bare', dir);
  stored('old11111', work, 100, { profile: 'bare' }); stored('new22222', work, 300, { createdAt: 2, profile: 'lite' }); stored('far33333', other, 200, { createdAt: 3, profile: 'bare' });
  // 서브에이전트는 시작 화면 목록에 오르지 않는다 (ticket session-exit-resume-new)
  EventLog.create(corePaths(dir).sessionsDir, { id: 'sub44444', vendor: 'codex', cwd: work, title: 'sub', vendorSessionId: null, createdAt: 4, permissionMode: null, raw: false, closedAt: 400, parent: { id: 'new22222', kind: 'child' }, team: { ...TEAM_PRESETS.subagent }, profile: 'bare' }).close();
  const card = (await run(dir, ['start-page', work])).stdout;
  assert.match(card, /<html lang="ko" data-start="card" data-cwd="[^"]+"/);
  assert.ok(!card.includes('./start.js') && !card.includes('./style.css') && card.includes('slcode.start.'), '주소 없이 돈다');
  // 에이전트 플러그인 관리의 입구는 시작 화면뿐 — 카드는 plugins.js 를 넣어 두고 요청은 start-call 로 (ticket slcode-agent-plugin-export-action)
  assert.ok(card.includes('globalThis.slcodePlugins = { pluginsPanel }') && !card.includes('export function pluginsPanel'), '카드에 관리 화면 모듈');
  assert.deepEqual(JSON.parse((await run(dir, ['start-call', 'plugins.list'])).stdout).plugins.map((p: { name: string }) => p.name).sort(), ['core', 'sfa']);
  assert.match((await run(dir, ['start-call', 'plugins.inspect', '{"name":"nope"}'])).stderr, /no agent plugin nope/);
  assert.match((await run(dir, ['start-call', 'session.list'])).stderr, /start-call <plugins.list\|/);
  const json = JSON.parse((await run(dir, ['start-page', work, '--json'])).stdout);
  assert.deepEqual([json.here.map((m: { id: string }) => m.id), json.all.map((m: { id: string }) => m.id)], [['new22222', 'old11111'], ['new22222', 'far33333', 'old11111']]);
  assert.deepEqual(json.here.map((m: { profile: string }) => m.profile), ['lite', 'bare'], '줄마다 시작 프로필 (ticket profile-start-friction)');
  const child = spawn(process.execPath, ['--import', TSX, CLI], { cwd: work, env: baseEnv(dir), stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(() => { if (child.exitCode === null) child.kill('SIGKILL'); });
  let out = '';
  child.stdout!.setEncoding('utf8'); child.stdout!.on('data', (d: string) => { out += d; });
  const t0 = Date.now(); while (!out.includes('\n') && child.exitCode === null && Date.now() - t0 < 15000) await sleep(50);
  const url = out.trim();
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/$/);
  assert.match(await (await fetch(url)).text(), /data-start="web"/);
  const api = (a: string, body: unknown, origin = url.slice(0, -1)) => fetch(`${url}api/${a}`, { method: 'POST', headers: { origin }, body: JSON.stringify(body) });
  assert.equal((await api('list', {}, 'http://evil.example')).status, 403);
  assert.deepEqual((await (await api('list', {})).json()).here.map((m: { id: string; live: boolean }) => [m.id, m.live]), [['new22222', false], ['old11111', false]]);
  assert.equal((await api('go', { resume: 'far33333' })).status, 400, '다른 폴더의 세션은 이 화면에서 열지 않는다');
  assert.equal((await api('go', {})).status, 400);
  assert.equal((await api('go', { resume: 'sub44444' })).status, 400, '서브에이전트는 이 화면에서 열지 않는다');
  assert.equal(EventLog.list(corePaths(dir).sessionsDir).length, 4, '고르기 전엔 새 세션이 없다');
  assert.equal((await api('go', { new: true })).status, 200);
  // 고른 뒤 새로 고친 화면은 세션 화면이다 — 진입 프로세스가 serve 가 뜰 때까지 연결을 쥐고 있다가 넘긴다
  assert.doesNotMatch(await (await fetch(url)).text(), /data-start=/);
  const meta = EventLog.list(corePaths(dir).sessionsDir).find((m) => !['old11111', 'new22222', 'far33333', 'sub44444'].includes(m.id))!;
  assert.deepEqual([meta.cwd, meta.fromStart, meta.profile], [work, true, 'lite']);
  // 시작 화면으로 — 대화 화면의 start.back. 빈 세션은 지우고 같은 주소에 시작 화면이 다시 열린다. 카드용 discard 는 시작 화면에서 연 세션만
  assert.match((await run(dir, ['discard', 'old11111'])).stderr, /only a session opened from the start screen/);
  const { WebSocket: WS } = await import('ws');
  const ws = new WS(url.replace('http', 'ws') + 'ws', { origin: url.slice(0, -1) });
  await new Promise((r) => ws.once('open', r));
  const replies = new Map<number, any>();
  ws.on('message', (d) => { const m = JSON.parse(String(d)); if (m.id) replies.set(m.id, m); });
  const rpc = async (id: number, method: string, params?: unknown) => { ws.send(JSON.stringify({ id, method, params })); for (let i = 0; i < 100 && !replies.has(id); i++) await sleep(50); return replies.get(id); };
  await rpc(1, 'core.auth', {});
  assert.deepEqual((await rpc(2, 'start.back', {})).result, { ok: true });
  let back = '';
  for (let i = 0; i < 100 && !back.includes('data-start='); i++) { await sleep(100); back = await fetch(url).then((r) => r.text(), () => ''); }
  assert.match(back, /data-start="web"/);
  assert.equal(EventLog.open(corePaths(dir).sessionsDir, meta.id), null, '빈 세션은 지웠다');
  child.kill('SIGINT');
  await new Promise((r) => child.on('exit', r));
});

// ---- 프로필 관리 화면 (ticket slcode-profile-manager, 사용자 결정 2026-11-18)
const config = (dir: string) => JSON.parse(fs.readFileSync(agentPaths(dir).config, 'utf8'));

test('이름 바꾸기: 옛 이름은 새 이름으로 이어 주고(두 번 바꿔도), 옛 이름으로 새 프로필을 만들면 끊기고, 이어 받은 프로필을 지우면 default 로 뜬다', async () => {
  const dir = await installed();
  await addProfile('a', 'bare', dir, ['core=on']);
  assert.deepEqual(await renameProfile('a', 'b', dir), { from: 'a', to: 'b' });
  assert.deepEqual(listProfiles(dir).map((r) => r.name), ['default', 'bare', 'b']);
  assert.deepEqual(sessionProfile('a', dir).name, 'b');
  assert.equal(getProfile('a', dir)!.plugins.core.on, true);
  await renameProfile('b', 'c', dir);
  assert.deepEqual(config(dir).profileRenames, { a: 'c', b: 'c' }, '여러 번 바꿔도 한 번에 풀린다');
  assert.deepEqual([sessionProfile('a', dir).name, sessionProfile('b', dir).name, sessionProfile('a', dir).missing], ['c', 'c', null]);
  // 고치는 길은 지금 이름만 받는다
  await assert.rejects(setProfile('a', ['core=off'], dir), /no profile a/);
  await assert.rejects(renameProfile('c', 'default', dir), /built-in/);
  await assert.rejects(renameProfile('default', 'x', dir), /built-in/);
  await assert.rejects(renameProfile('c', 'c', dir), /already has that name/);
  await assert.rejects(renameProfile('nope', 'x', dir), /no profile nope/);
  await addProfile('d', 'default', dir);
  await assert.rejects(renameProfile('c', 'd', dir), /already exists/);
  // 옛 이름 a 로 새 프로필 — 그때부터 a 는 새 프로필
  await addProfile('a', 'default', dir);
  assert.deepEqual(config(dir).profileRenames, { b: 'c' });
  assert.equal(sessionProfile('a', dir).name, 'a');
  // 되돌려 바꾸기 c → b: b 는 다시 진짜 이름, c 가 b 로 이어진다
  await renameProfile('c', 'b', dir);
  assert.deepEqual(config(dir).profileRenames, { c: 'b' });
  // 이어 받은 프로필을 지우면 기록도 지운다 — 옛 이름의 세션은 default 와 사유
  await removeProfile('b', dir);
  assert.equal(config(dir).profileRenames, undefined);
  assert.deepEqual([sessionProfile('c', dir).name, sessionProfile('c', dir).missing], ['default', 'c']);
});

test('기본 제공 고치기 (ticket builtin-profile-edit): 달라진 값만 profiles.<이름> 에 남기고 읽을 때 기본 제공 값에 얹는다, unset·reset 은 기본 제공 값으로', async () => {
  const dir = await installed();
  const ap = agentPaths(dir), stored = () => (readConfig(ap) as any).profiles?.default;
  let r = await setProfile('default', ['claude.user=on', 'claude.project=off', 'core=off', 'sfa.ponytail=on'], dir);
  assert.deepEqual(stored(), { plugins: { core: { on: false }, sfa: { parts: { ponytail: true } } }, units: { 'claude.user': true } }, '기본 제공 값과 같은 claude.project=off 는 남기지 않는다');
  assert.equal(r.profile.units!['claude.user'], true);
  assert.equal(r.profile.units!['claude.agent'], false, '고치지 않은 항목은 기본 제공 값');
  assert.deepEqual(getProfile('default', dir), r.profile);
  assert.deepEqual(builtinEdits('default', dir), ['core', 'sfa.ponytail', 'claude.user']);
  const row = listProfiles(dir).find((x) => x.name === 'default')!;
  assert.deepEqual([row.edited, row.base], [['core', 'sfa.ponytail', 'claude.user'], BUILTIN_PROFILES.default]);
  assert.deepEqual(listProfiles(dir).map((x) => x.name), ['default', 'bare'], '고친 값은 사용자 프로필로 보이지 않는다');
  // 줄마다 되돌리기 — unset 은 기본 제공 값으로, 같은 값으로 바꾼 것도 걷는다
  r = await setProfile('default', ['claude.user=off'], dir, ['core']);
  assert.deepEqual(stored(), { plugins: { sfa: { parts: { ponytail: true } } } });
  assert.equal(r.profile.units!['claude.user'], false);
  // 복제는 고친 값까지
  await addProfile('copy', 'default', dir);
  assert.deepEqual(getProfile('copy', dir)!.plugins, { sfa: { parts: { ponytail: true } } });
  // 전체 되돌리기 — 항목째 지운다
  assert.deepEqual(await resetProfile('default', dir), { name: 'default', cleared: ['sfa.ponytail'] });
  assert.equal(stored(), undefined);
  assert.deepEqual(getProfile('default', dir), BUILTIN_PROFILES.default);
  assert.deepEqual(await resetProfile('default', dir), { name: 'default', cleared: [] });
  await assert.rejects(resetProfile('copy', dir), /not a built-in profile/);
  // CLI — set·list·reset
  assert.equal((await run(dir, ['profile', 'set', 'bare', 'claude.agent=off'])).code, 0);
  assert.match((await run(dir, ['profile', 'list'])).stdout, /^bare \(built-in, 1 edited: claude\.agent\)$/m);
  assert.match((await run(dir, ['profile', 'reset', 'bare'])).stdout, /bare 프로필을 기본 제공 값으로 되돌렸습니다 \(고친 값 1개 지움: claude\.agent\)/);
  assert.deepEqual(builtinEdits('bare', dir), []);
});

test('되돌리기(unset): 플러그인 on·part·옵션 값을 지워 따름으로 — other-plugins·없는 part 는 거절하고 아무것도 바꾸지 않는다', async () => {
  const dir = await installed();
  await addProfile('p', 'default', dir, ['core=off', 'sfa.ponytail=on', 'sfa.proactive=true']);
  let r = await setProfile('p', [], dir, ['core']);
  assert.deepEqual(r.profile.plugins, { sfa: { parts: { ponytail: true }, options: { proactive: true } } }, '빈 칸은 걷는다');
  r = await setProfile('p', ['core=on'], dir, ['sfa.ponytail', 'sfa.proactive']);
  assert.deepEqual(r.profile.plugins, { core: { on: true } });
  for (const [key, why] of [['other-plugins', /always has a value/], ['sfa.nope', /no part or option named nope/], ['nope', /no agent plugin nope/]] as const) {
    await assert.rejects(setProfile('p', ['sfa=off'], dir, [key]), why);
  }
  assert.deepEqual(getProfile('p', dir)!.plugins, { core: { on: true } }, '틀리면 아무것도 바꾸지 않는다');
  // 지운 플러그인의 남은 값도 지울 수 있다
  await setProfile('p', ['sfa.ponytail=on'], dir);
  await removePlugin('sfa', dir);
  assert.deepEqual((await setProfile('p', [], dir, ['sfa.ponytail'])).profile.plugins, { core: { on: true } });
  await assert.rejects(setProfile('p', [], dir, ['sfa.base']), /no agent plugin sfa/);
});

test('화면 요청(profile.*): 웹 api·카드 start-call 이 CLI 와 같은 결과 — list 에 플러그인 설정 값, 고치기·이름 바꾸기·지우기, 틀린 요청은 거절', async () => {
  const dir = await installed();
  await setPlugin('sfa', ['proactive=true'], dir);
  const call = (m: string, p: unknown = {}) => profileMethod(dir, m as ProfileMethod, p) as Promise<any>;
  await call('profile.add', { name: 'w', from: 'bare' });
  await call('profile.set', { name: 'w', set: ['core=on', 'core.ponytail=on'] });
  await call('profile.set', { name: 'w', unset: ['core.ponytail'] });
  await call('profile.rename', { from: 'w', to: 'web' });
  const list = await call('profile.list');
  const cliList = JSON.parse((await run(dir, ['profile', 'list', '--json'])).stdout);
  assert.deepEqual(list.profiles.map(({ summary: _s, ...r }: any) => r), cliList, '화면과 CLI 가 같다');
  assert.equal(list.profiles.find((r: any) => r.name === 'web').summary, '플러그인 core · Claude 사용자 설정 · 프로젝트 설정 · 끈 항목 slcode 지시문, slcode 도구, 프롬프트 고정 외 1');
  const sfa = list.plugins.find((x: any) => x.name === 'sfa');
  assert.deepEqual([sfa.parts.map((x: any) => [x.name, x.required, x.default]), sfa.options], [[['base', true, true], ['ponytail', false, false]], [{ name: 'proactive', type: 'boolean', value: true, default: false, label: null }]]);
  await assert.rejects(call('profile.set', { name: 'web' }), /needs set or unset/);
  await assert.rejects(call('profile.set', { name: 'web', set: 'core=on' }), /array of strings/);
  await assert.rejects(call('profile.rename', { from: 'web', to: 'bare' }), /built-in/);
  assert.deepEqual(await call('profile.remove', { name: 'web' }), { name: 'web', removed: true });
  // 카드 start-call 과 CLI rename·--unset
  assert.equal((await run(dir, ['profile', 'add', 'x', '--from', 'bare', 'core=on'])).code, 0);
  const un = await run(dir, ['profile', 'set', 'x', '--unset', 'core', '--json']);
  assert.equal(un.code, 0, un.stderr);
  assert.deepEqual(JSON.parse(un.stdout).profile.plugins, {});
  assert.deepEqual(JSON.parse((await run(dir, ['profile', 'rename', 'x', 'y', '--json'])).stdout), { from: 'x', to: 'y' });
  assert.equal((await run(dir, ['profile', 'rename', 'y'])).code, 2);
  const viaCard = JSON.parse((await run(dir, ['start-call', 'profile.list'])).stdout);
  assert.deepEqual(viaCard.profiles.map((r: any) => r.name), ['default', 'bare', 'y']);
  assert.match((await run(dir, ['start-call', 'profile.reset', '{"name":"y"}'])).stderr, /not a built-in profile/);
  // 카드 html 에 화면 모듈
  const card = (await run(dir, ['start-page', os.tmpdir()])).stdout;
  assert.ok(card.includes('globalThis.slcodeProfiles = { profilesPanel }') && !card.includes('export function profilesPanel'), '카드에 프로필 화면 모듈');
  // 프로필 창이 쓰는 세션 구성 창 — 모듈 넷을 한 스크립트로 이어 붙인다 (ticket slcode-profile-builtin-revamp 할 것 3)
  assert.ok(card.includes('globalThis.slcodePreview = { previewDialog, h }') && !/^import .*from '\.\/settings\.js';$/m.test(card), '카드에 세션 구성 창');
});

test('요약 줄은 끈 항목을 이름으로 — 도구는 도구 이름, slcode 절은 하나로 묶고 셋 넘으면 외 N (ticket profile-start-friction)', () => {
  const dir = tmp('state');
  assert.equal(profileSummary(getProfile('default', dir)!), '플러그인 전부 · Claude 설정 끔 · 지침 파일 CLAUDE.md 우선 · 내장 skill 숨김 · 끈 항목 Agent, Workflow, ListAgents 외 24');
  assert.equal(profileSummary({ plugins: {}, rest: true, units: { 'claude.web': false, 'claude.git': false } }), '플러그인 전부 · Claude 사용자 설정 · 프로젝트 설정 · 끈 항목 WebFetch·WebSearch, git');
});
