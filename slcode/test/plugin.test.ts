// 플러그인 바이너리 자가 설치 (ticket slcode-plugin-selfinstall) — repo 루트 main.js 의 순수 함수와, 가짜 MainApi 로 돌린 새 방식 main(ticket
// slcode-plugin-v2)의 설치 흐름·셸 동사·승인 알림.
import { test } from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error — 빌드 없는 JS 플러그인
import * as mod from '../../main.js';
// @ts-expect-error — 빌드 없는 JS 플러그인 (카드 화면 — 모듈 최상위는 DOM 에 닿지 않는다)
import * as cardMod from '../../views/session.js';
// @ts-expect-error — 빌드 없는 JS 플러그인
import * as rendererMod from '../../renderer.js';

// repo 루트에 package.json 이 없어 tsx 가 main.js 를 CJS 로 감싼다 — named export 가 default 아래로 온다
const plugin = mod.default ?? mod;

const { satisfies, pickRelease, installState, platformOf, assetName } = plugin;

test('satisfies: 고정·^·~ 조건', () => {
  assert.equal(satisfies('0.1.0', '0.1.0'), true);
  assert.equal(satisfies('0.1.1', '0.1.0'), false);
  assert.equal(satisfies('0.1.5', '^0.1.0'), true);
  assert.equal(satisfies('0.2.0', '^0.1.0'), false); // 0.x 의 ^ 는 minor 고정
  assert.equal(satisfies('0.0.9', '^0.1.0'), false);
  assert.equal(satisfies('1.9.0', '^1.2.0'), true);
  assert.equal(satisfies('2.0.0', '^1.2.0'), false);
  assert.equal(satisfies('0.0.3', '^0.0.3'), true);
  assert.equal(satisfies('0.0.4', '^0.0.3'), false);
  assert.equal(satisfies('1.2.9', '~1.2.0'), true);
  assert.equal(satisfies('1.3.0', '~1.2.0'), false);
  assert.equal(satisfies('0.2.0-rc.1', '^0.1.0'), false); // 범위는 정식 release 만
  assert.equal(satisfies('0.2.0-rc.1', '0.2.0-rc.1'), true); // 고정은 그 하나
  assert.equal(satisfies('garbage', '^0.1.0'), false);
  assert.throws(() => satisfies('0.1.0', '>=0.1'), /조건을 읽을 수 없습니다/);
});

const rel = (tag: string, plats: string[], extra: object = {}) => ({
  tag_name: tag, draft: false, prerelease: false,
  assets: plats.map((p) => ({ name: assetName(tag.slice(1), p), browser_download_url: `https://dl/${tag}/${p}.zip` })),
  ...extra,
});

test('pickRelease: 조건 안의 최신, 그 플랫폼 자산', () => {
  const rs = [rel('v0.1.0', ['linux-x64', 'win-x64']), rel('v0.1.3', ['linux-x64', 'win-x64']), rel('v0.2.0', ['linux-x64', 'win-x64']), rel('v0.1.2', ['linux-x64'])];
  assert.deepEqual(pickRelease(rs, '^0.1.0', 'linux-x64'), { version: '0.1.3', url: 'https://dl/v0.1.3/linux-x64.zip' });
  assert.deepEqual(pickRelease(rs, '0.1.2', 'linux-x64'), { version: '0.1.2', url: 'https://dl/v0.1.2/linux-x64.zip' });
  assert.match(pickRelease(rs, '0.1.2', 'win-x64').error, /slcode-0\.1\.2-win-x64\.zip 가 없습니다/);
  assert.match(pickRelease(rs, '^1.0.0', 'linux-x64').error, /맞는 slcode release 가 없습니다/);
});

test('pickRelease: arm64·x64 가 각자의 자산을 고르고, arm64 자산이 없는 옛 release 는 건너뛴다', () => {
  const rs = [rel('v0.5.6', ['linux-x64', 'win-x64']), rel('v0.5.7', ['linux-x64', 'linux-arm64', 'win-x64'])];
  assert.deepEqual(pickRelease(rs, '^0.5.6', 'linux-arm64'), { version: '0.5.7', url: 'https://dl/v0.5.7/linux-arm64.zip' });
  assert.deepEqual(pickRelease(rs, '^0.5.6', 'linux-x64'), { version: '0.5.7', url: 'https://dl/v0.5.7/linux-x64.zip' });
  assert.match(pickRelease(rs.slice(0, 1), '^0.5.6', 'linux-arm64').error, /slcode-0\.5\.6-linux-arm64\.zip 가 없습니다/);
  assert.equal(pickRelease(rs.slice(0, 1), '^0.5.6', 'linux-x64').version, '0.5.6');
});

test('pickRelease: draft·v 없는 태그·이상한 응답은 건너뛴다', () => {
  const rs = [rel('v0.1.9', ['linux-x64'], { draft: true }), rel('0.1.8', ['linux-x64']), { tag_name: 'v0.1.1' }, rel('v0.1.1', ['linux-x64'])];
  assert.equal(pickRelease(rs, '^0.1.0', 'linux-x64').version, '0.1.1');
  assert.ok(pickRelease({ message: 'Not Found' }, '^0.1.0', 'linux-x64').error);
});

const mf = (version: string, platform = 'linux-x64') => JSON.stringify({ version, platform, node: '24.21.0' });

test('installState: manifest 원문 → 없음·조건 밖·설치됨', () => {
  assert.equal(installState(null, '^0.1.0', 'linux-x64'), 'none');
  assert.equal(installState('{broken', '^0.1.0', 'linux-x64'), 'none');
  assert.equal(installState(mf('0.1.4', 'win-x64'), '^0.1.0', 'linux-x64'), 'none'); // 다른 플랫폼 zip
  assert.equal(installState(mf('0.0.9'), '^0.1.0', 'linux-x64'), 'outdated');
  assert.equal(installState(mf('0.1.4'), '^0.1.0', 'linux-x64'), 'installed');
});

test('platformOf: api.platform 의 Rust 표기 → zip 플랫폼', () => {
  assert.equal(platformOf({ os: 'linux', arch: 'x86_64' }), 'linux-x64');
  assert.equal(platformOf({ os: 'windows', arch: 'x86_64' }), 'win-x64');
  assert.equal(platformOf({ os: 'linux', arch: 'aarch64' }), 'linux-arm64');
  assert.throws(() => platformOf({ os: 'windows', arch: 'aarch64' }), /지원하지 않는 플랫폼입니다: windows\/aarch64/);
  assert.throws(() => platformOf({ os: 'macos', arch: 'aarch64' }), /지원하지 않는 플랫폼/);
});
test('closedRows: id 없는 resume 카드 목록 — 그 폴더의 꺼진 세션을 꺼진 순서로, 서브에이전트(team.inputControl)는 빼고 팀원·fork 는 남긴다 (ticket session-exit-resume-new)', () => {
  const rows = [
    { id: 'lead', cwd: '/w', live: false, closedAt: 300, updatedAt: 9, parent: null },
    { id: 'sub', cwd: '/w', live: false, closedAt: 400, updatedAt: 9, parent: { id: 'lead', kind: 'child' }, team: { inputControl: true, endWithLeader: true } }, // 리더보다 늦게 꺼졌다
    { id: 'worker', cwd: '/w', live: false, closedAt: 250, updatedAt: 9, parent: { id: 'lead', kind: 'child' }, team: { inputControl: false, endWithLeader: false } },
    { id: 'fork', cwd: '/w', live: false, closedAt: 200, updatedAt: 9, parent: { id: 'lead', kind: 'fork', seq: 3 } },
    { id: 'old', cwd: '/w', live: false, updatedAt: 100 },
    { id: 'on', cwd: '/w', live: true, updatedAt: 999 },
    { id: 'far', cwd: '/x', live: false, closedAt: 500, updatedAt: 9 },
  ];
  assert.deepEqual(plugin.closedRows(rows, '/w').map((r: { id: string }) => r.id), ['lead', 'worker', 'fork', 'old']);
});


// ---- 새 방식 main — 가짜 MainApi(folder·platform·proc·window)·fetch(GitHub). 카드 화면이 부르는 host 인터페이스와 셸 동사를 직접 부른다
type Call = string;
const releases = [rel('v0.1.0', ['linux-x64', 'win-x64']), rel('v0.1.2', ['linux-x64', 'linux-arm64', 'win-x64'])];
function fakeApi(files: Record<string, string>, opts: { settings?: Record<string, string>; fetched?: unknown; arch?: string; tmuxWin?: boolean; run?: (cmd: string) => { code: number; stdout: string; stderr: string } | undefined; windows?: Record<string, unknown> } = {}) {
  const calls: Call[] = [];
  const exposed: Record<string, any> = {}; const verbs: Record<string, any> = {};
  const win = (id: string) => ({ id, call: async (iface: string, method: string, arg: unknown) => { calls.push(`call ${id} ${iface}.${method} ${JSON.stringify(arg)}`); return opts.windows?.[id]; } });
  const api = {
    settings: { get: async (k: string) => opts.settings?.[k], onChange: () => () => {} },
    storage: { get: async () => undefined, set: async () => {} },
    proc: { run: async (cmd: string) => { calls.push(`proc ${cmd}`); return { code: 0, stdout: '[]', stderr: '', ...opts.run?.(cmd), truncated: false }; } },
    verbs: { handle: (name: string, run: unknown) => { verbs[name] = run; } },
    expose: (name: string, impl: unknown) => { exposed[name] = impl; return () => {}; },
    notify: async (msg: string, o?: { color?: string; tmux?: string }) => { calls.push(`notify ${o?.color ?? '-'} ${o?.tmux ?? '-'} ${msg}`); },
    window: {
      main: async (u?: { tmux?: string }) => { calls.push(`window ${u?.tmux ?? '-'}`); return u?.tmux && !opts.tmuxWin ? null : win(u?.tmux ? `w${u.tmux}` : 'wmain'); },
      all: async () => Object.keys(opts.windows ?? {}).map(win),
    },
    platform: async () => { calls.push('platform'); return { os: 'linux', arch: opts.arch ?? 'x86_64' }; },
    folder: {
      path: '/host/plugins/slcode',
      read: async (rel: string) => files[rel] ?? null,
      fetch: async (url: string, sub: string) => {
        calls.push(`fetch ${url} -> ${sub}`);
        const m = opts.fetched ?? { version: '0.1.2', platform: 'linux-x64', node: '24.21.0' };
        files[`${sub}/manifest.json`] = JSON.stringify(m);
        return { manifest: m };
      },
      deploy: async (sub: string) => { calls.push(`deploy ${sub}`); return `/remote/cache/slcode/abc123`; },
    },
  };
  return { api, calls, exposed, verbs };
}
function stubGithub(calls: Call[]) {
  const real = globalThis.fetch;
  globalThis.fetch = (async (u: string | URL) => {
    calls.push(`github ${String(u)}`);
    return new Response(JSON.stringify(releases));
  }) as typeof fetch;
  return () => { globalThis.fetch = real; };
}
const PLUGIN_JSON = JSON.stringify({ id: 'slcode', binary: { repo: 'hve4638/slcode', version: '^0.1.0' } });
/** activate 한 뒤 fn — 끝나면 deactivate */
async function withMain(files: Record<string, string>, opts: Parameters<typeof fakeApi>[1], fn: (f: ReturnType<typeof fakeApi> & { exports?: any }) => Promise<void>) {
  const f: ReturnType<typeof fakeApi> & { exports?: any } = fakeApi(files, opts);
  const restore = stubGithub(f.calls);
  try { f.exports = plugin.activate(f.api); await fn(f); } finally { restore(); plugin.deactivate(); }
  return f.calls;
}
const listed = (files: Record<string, string>, opts: Parameters<typeof fakeApi>[1] = {}) =>
  withMain(files, opts, async ({ exposed }) => { await exposed.host.list(false).catch(() => {}); });
const LIST = "proc '/remote/cache/slcode/abc123/bin/slcode' list --json";

test('main: manifest 가 없으면 조건 안 최신 release 를 받아 deploy 경로의 bin/slcode 를 쓴다', async () => {
  const calls = await listed({ 'plugin.json': PLUGIN_JSON });
  assert.ok(calls.includes('github https://api.github.com/repos/hve4638/slcode/releases?per_page=100'));
  assert.ok(calls.includes('fetch https://dl/v0.1.2/linux-x64.zip -> bin/linux-x64'));
  assert.ok(calls.includes('deploy bin/linux-x64'));
  assert.ok(calls.includes(LIST));
});

test('main: aarch64 는 linux-arm64 zip 을 받고 터미널 명령 자리(bin/linux-x64)에 링크를 둔다, x64 는 링크를 만들지 않는다', async () => {
  const LN = "proc ln -sfn linux-arm64 '/remote/cache/slcode/abc123/../linux-x64'";
  const arm = await listed({ 'plugin.json': PLUGIN_JSON }, { arch: 'aarch64', fetched: { version: '0.1.2', platform: 'linux-arm64', node: '24.21.0' } });
  assert.ok(arm.includes('fetch https://dl/v0.1.2/linux-arm64.zip -> bin/linux-arm64'));
  assert.ok(arm.includes('deploy bin/linux-arm64'));
  assert.ok(arm.includes(LN));
  assert.ok(arm.includes(LIST));
  const x64 = await listed({ 'plugin.json': PLUGIN_JSON });
  assert.ok(!x64.some((c) => c.includes('ln -sfn')));
});

test('main: 조건 안 manifest 면 조회·받기 없이 deploy, 조건 밖·다른 플랫폼이면 다시 받는다', async () => {
  for (const [manifest, refetch] of [[mf('0.1.0'), false], [mf('0.0.1'), true], [mf('0.1.0', 'win-x64'), true]] as const) {
    const calls = await listed({ 'plugin.json': PLUGIN_JSON, 'bin/linux-x64/manifest.json': manifest });
    assert.equal(calls.some((c) => c.startsWith('github ')), refetch, manifest);
    assert.equal(calls.some((c) => c.startsWith('fetch ')), refetch, manifest);
    assert.ok(calls.includes(LIST), manifest);
  }
});

test('main: 받은 zip 의 manifest 가 고른 release 와 맞지 않으면 실행하지 않는다', async () => {
  const calls = await listed({ 'plugin.json': PLUGIN_JSON }, { fetched: { version: '0.1.2', platform: 'win-x64' } });
  assert.ok(calls.some((c) => c.startsWith('fetch ')));
  assert.ok(!calls.some((c) => c.startsWith('deploy ') || c.includes(' list')));
});

test('main: 설정 bin 이 있으면 받지 않고 그 명령을 쓴다', async () => {
  const calls = await listed({ 'plugin.json': PLUGIN_JSON }, { settings: { bin: '/opt/slcode/bin/slcode' } });
  assert.ok(calls.includes('proc /opt/slcode/bin/slcode list --json'));
  assert.ok(!calls.some((c) => c === 'platform' || c.startsWith('github ') || c.startsWith('fetch ')));
});

test('main command: 카드 서비스 명령 — new 는 폴더·옵션, resume 은 id, 핸드오프는 --takeover, 설정 dir 은 --dir', async () => {
  const files = { 'plugin.json': PLUGIN_JSON, 'bin/linux-x64/manifest.json': mf('0.1.0') };
  await withMain(files, { settings: { dir: '/d x' } }, async ({ exposed }) => {
    const bin = "'/remote/cache/slcode/abc123/bin/slcode'";
    assert.equal(await exposed.host.command({ spawn: { cwd: '/w s', vendor: 'codex', title: 'T', model: 'gpt-x' } }), `${bin} new '/w s' --vendor 'codex' --title 'T' --model 'gpt-x' --stdio --no-web --dir '/d x'`);
    assert.equal(await exposed.host.command({ id: 'sess-1', takeover: true }), `${bin} resume 'sess-1' --stdio --no-web --takeover --dir '/d x'`);
    assert.equal(await exposed.host.command({ takeover: true }), `${bin} new --stdio --no-web --dir '/d x'`, 'id 없는 takeover 는 무시');
    // effort 는 옵션, 첫 프롬프트는 맨 끝 -- 뒤에 (ticket slcode-new-effort-prompt) — resume 에는 싣지 않는다
    assert.equal(await exposed.host.command({ spawn: { cwd: '/w', effort: 'high', prompt: "fix the 'login' bug\nnow" } }), `${bin} new '/w' --effort 'high' --stdio --no-web --dir '/d x' -- 'fix the '\\''login'\\'' bug\nnow'`);
    assert.equal(await exposed.host.command({ id: 'sess-1', spawn: { prompt: 'x' } }), `${bin} resume 'sess-1' --stdio --no-web --dir '/d x'`);
    // 세션 env 는 쌍마다 --env (ticket slcode-new-session-env) — resume 에는 싣지 않는다
    assert.equal(await exposed.host.command({ spawn: { cwd: '/w', env: ['A=1', "B=it's"] } }), `${bin} new '/w' --env 'A=1' --env 'B=it'\\''s' --stdio --no-web --dir '/d x'`);
    assert.equal(await exposed.host.command({ id: 'sess-1', spawn: { env: ['A=1'] } }), `${bin} resume 'sess-1' --stdio --no-web --dir '/d x'`);
    // 세션 인자는 쌍마다 --param (ticket slcode-agent-plugin-part-when) — resume 에는 싣지 않는다
    assert.equal(await exposed.host.command({ spawn: { cwd: '/w', params: ['ORCH_ROLE=worker', 'B=x y'] } }), `${bin} new '/w' --param 'ORCH_ROLE=worker' --param 'B=x y' --stdio --no-web --dir '/d x'`);
    assert.equal(await exposed.host.command({ id: 'sess-1', spawn: { params: ['A=1'] } }), `${bin} resume 'sess-1' --stdio --no-web --dir '/d x'`);
  });
});

// ---- 셸 동사 — main 이 요청자 터미널의 메인 창 renderer(slcode/cards)에 카드를 열게 한다
test('slcode.resume 동사: --id 는 그 세션 카드를 요청자 창에 열고 id 를 돌려준다(--parent 는 리더 카드 아래로), 없으면 그 폴더의 꺼진 세션을 고르는 카드', async () => {
  const files = { 'plugin.json': PLUGIN_JSON };
  const calls = await withMain(files, { tmuxWin: true }, async ({ verbs }) => {
    assert.equal(await verbs['slcode.resume']({ id: 'sess-1' }, { cwd: '/home', tmux: '$3' }), 'sess-1');
    assert.equal(await verbs['slcode.resume']({ id: 'sess-2', parent: 'lead-1' }, { cwd: '/home', tmux: '$3' }), 'sess-2');
    assert.equal(await verbs['slcode.resume']({ cwd: '/w s' }, { cwd: '/home', tmux: null }), undefined);
    assert.equal(await verbs['slcode.resume']({}, { cwd: '/home/me', tmux: '$3' }), undefined);
    assert.equal(await verbs['slcode.resume']({ id: 'sess-3', focus: true }, { cwd: '/home', tmux: '$3' }), 'sess-3');
  });
  assert.ok(calls.includes('call w$3 slcode/cards.open {"id":"sess-3","tmux":"$3","focus":true}'), '사람이 친 resume(--focus)은 renderer 에 focus 로');
  assert.ok(calls.includes('call w$3 slcode/cards.open {"id":"sess-1","tmux":"$3"}'));
  assert.ok(calls.includes('call w$3 slcode/cards.open {"id":"sess-2","tmux":"$3","parent":"lead-1"}'), 'team new 가 넘긴 리더');
  assert.ok(calls.includes('call wmain slcode/cards.open {"pick":"/w s","tmux":null}'), 'tmux 없는 요청자는 이 머신의 메인 창');
  assert.ok(calls.includes('call w$3 slcode/cards.open {"pick":"/home/me","tmux":"$3"}'), '폴더 기본값은 요청자 cwd');
});

test('slcode.team 동사: --leader 를 SLCODE_SESSION_ID 로 slcode team new 를 요청자 cwd 에서 돌리고, 팀원 카드를 요청자 창에 열고 id 를 돌려준다 (ticket slcode-team-plugin-verb)', async () => {
  const files = { 'plugin.json': PLUGIN_JSON };
  const runs: { cmd: string; cwd?: string }[] = [];
  const calls = await withMain(files, { tmuxWin: true, run: (cmd) => (cmd.includes(" 'team' 'new'") ? { code: 0, stdout: 'ab12cd34\n', stderr: 'teammate ab12cd34 started' } : undefined) }, async ({ verbs, api }) => {
    const run = api.proc.run;
    api.proc.run = async (cmd: string, o?: { cwd?: string }) => { runs.push({ cmd, cwd: o?.cwd }); return run(cmd); };
    await assert.rejects(verbs['slcode.team']({ prompt: 'x' }, { cwd: '/w', tmux: '$3' }), /needs --leader/);
    const id = await verbs['slcode.team']({ leader: 'L1', teammate: true, worktree: 'feat/x', name: 'w 1', options: '{"notifyEnd":false}', env: 'A=1\nB=2', param: 'P=v', prompt: "it's go" }, { cwd: '/w s', tmux: '$3' });
    assert.equal(id, 'ab12cd34');
    await assert.rejects(verbs['slcode.team']({ leader: 'L1', env: 'SLCODE_X=1' }, { cwd: '/w', tmux: '$3' }), /SLCODE_\* names cannot be given/);
  });
  const team = runs.find((r) => r.cmd.includes(" 'team' 'new'"))!;
  assert.equal(team.cmd, "SLCODE_SESSION_ID='L1' SUPERLITE_SOCK= '/remote/cache/slcode/abc123/bin/slcode' 'team' 'new' '--teammate' '--worktree' 'feat/x' '--name' 'w 1' '--options' '{\"notifyEnd\":false}' '--env' 'A=1' '--env' 'B=2' '--param' 'P=v' -- 'it'\\''s go'");
  assert.equal(team.cwd, '/w s', '요청자 cwd 에서 — --worktree 는 그 checkout 의 HEAD, 상대 --cwd 의 기준');
  assert.ok(calls.includes('call w$3 slcode/cards.open {"id":"ab12cd34","tmux":"$3","parent":"L1"}'), '카드는 요청자 deck 의 리더 카드 아래에');
});

test('slcode.team 동사: CLI 가 거절하면 그 사유로 throw 하고 카드를 열지 않는다. 카드를 못 열어도 id 를 돌려주고 알린다', async () => {
  const files = { 'plugin.json': PLUGIN_JSON };
  const calls = await withMain(files, { tmuxWin: false, run: (cmd) => (cmd.includes(" 'team' 'new'") ? (cmd.includes("'bad'") ? { code: 1, stdout: '', stderr: '[slcode] session bad is not live\n' } : { code: 0, stdout: 'ab12cd34\n', stderr: '' }) : undefined) }, async ({ verbs }) => {
    await assert.rejects(verbs['slcode.team']({ leader: 'L1', name: 'bad' }, { cwd: '/w', tmux: '$3' }), /^Error: session bad is not live$/);
    assert.equal(await verbs['slcode.team']({ leader: 'L1' }, { cwd: '/w', tmux: '$3' }), 'ab12cd34');
  });
  assert.ok(!calls.some((c) => c.includes('cards.open')));
  assert.ok(calls.some((c) => c.startsWith('notify orange $3 팀원 ab12cd34 의 카드를 열지 못했습니다')));
});

test('slcode.new 동사: 요청자 창에 key·폴더·옵션으로 카드를 열고, 카드 화면이 started 로 알린 세션 id 를 돌려준다 (두 번째 started 는 무시)', async () => {
  await withMain({ 'plugin.json': PLUGIN_JSON }, { tmuxWin: true }, async ({ verbs, exposed, calls }) => {
    const out = verbs['slcode.new']({ cwd: '/w s', vendor: 'codex', title: 'T' }, { cwd: '/home', tmux: '$3' });
    await new Promise((r) => setTimeout(r, 10));
    const open = calls.find((c) => c.startsWith('call w$3 slcode/cards.open '))!;
    const arg = JSON.parse(open.slice('call w$3 slcode/cards.open '.length));
    assert.deepEqual(arg.spawn, { cwd: '/w s', vendor: 'codex', title: 'T' });
    assert.equal(arg.tmux, '$3'); assert.equal(arg.title, 'T'); assert.match(arg.key, /^s/); assert.equal(arg.focus, undefined, '기본은 포커스 없음');
    exposed.host.started(arg.key, 'sess-9');
    exposed.host.started(arg.key, 'sess-other');
    assert.equal(await out, 'sess-9');
    // 기동 실패는 동사 오류로
    const bad = verbs['slcode.new']({}, { cwd: '/home/me', tmux: '$3' });
    await new Promise((r) => setTimeout(r, 10));
    const arg2 = JSON.parse(calls.filter((c) => c.startsWith('call w$3 slcode/cards.open ')).at(-1)!.slice('call w$3 slcode/cards.open '.length));
    assert.equal(arg2.spawn.cwd, '/home/me', '폴더 기본값은 요청자 cwd');
    exposed.host.failed(arg2.key, '받기 실패');
    await assert.rejects(bad, /받기 실패/);
    // effort·첫 프롬프트는 spawn 으로, Claude 의 effort 이름 오타는 카드를 열기 전에 거절 (Codex 는 이름을 보지 않는다)
    const n = calls.length;
    await assert.rejects(verbs['slcode.new']({ effort: 'hgih' }, { cwd: '/w', tmux: '$3' }), /unknown effort 'hgih' for claude \(low\|medium\|high\|xhigh\|max\)/);
    assert.equal(calls.length, n, '카드를 열지 않는다');
    void verbs['slcode.new']({ vendor: 'codex', effort: 'turbo', prompt: 'go' }, { cwd: '/w', tmux: '$3' });
    await new Promise((r) => setTimeout(r, 10));
    const arg3 = JSON.parse(calls.filter((c) => c.startsWith('call w$3 slcode/cards.open ')).at(-1)!.slice('call w$3 slcode/cards.open '.length));
    assert.deepEqual(arg3.spawn, { cwd: '/w', vendor: 'codex', effort: 'turbo', prompt: 'go' });
    assert.equal(arg3.focus, undefined);
    exposed.host.started(arg3.key, 'sess-3');
    // model 의 공급자 앞머리는 벤더를 고르고 떼어 낸다 (임시) — 벤더가 어긋나면 카드를 열기 전에 거절
    void verbs['slcode.new']({ model: 'openai:gpt-5.6-sol', effort: 'minimal' }, { cwd: '/w', tmux: '$3' });
    await new Promise((r) => setTimeout(r, 10));
    const arg4 = JSON.parse(calls.filter((c) => c.startsWith('call w$3 slcode/cards.open ')).at(-1)!.slice('call w$3 slcode/cards.open '.length));
    assert.deepEqual(arg4.spawn, { cwd: '/w', vendor: 'codex', model: 'gpt-5.6-sol', effort: 'minimal' });
    exposed.host.started(arg4.key, 'sess-4');
    // --focus(사람이 친 slcode new)는 renderer 에 focus 로
    void verbs['slcode.new']({ focus: true }, { cwd: '/w', tmux: '$3' });
    await new Promise((r) => setTimeout(r, 10));
    const arg5 = JSON.parse(calls.filter((c) => c.startsWith('call w$3 slcode/cards.open ')).at(-1)!.slice('call w$3 slcode/cards.open '.length));
    assert.equal(arg5.focus, true);
    exposed.host.started(arg5.key, 'sess-5');
    const m = calls.length;
    await assert.rejects(verbs['slcode.new']({ vendor: 'claude', model: 'openai:gpt-x' }, { cwd: '/w', tmux: '$3' }), /is a codex model but --vendor is claude/);
    assert.equal(calls.length, m);
    // --env (ticket slcode-new-session-env) — 한 값의 줄바꿈 쌍, 배열(option 반복을 모으는 superlite)도. 이름 오류·SLCODE_* 는 카드를 열기 전에 거절
    void verbs['slcode.new']({ env: 'A=1\nB=x=y\n' }, { cwd: '/w', tmux: '$3' });
    await new Promise((r) => setTimeout(r, 10));
    const arg6 = JSON.parse(calls.filter((c) => c.startsWith('call w$3 slcode/cards.open ')).at(-1)!.slice('call w$3 slcode/cards.open '.length));
    assert.deepEqual(arg6.spawn.env, ['A=1', 'B=x=y']);
    exposed.host.started(arg6.key, 'sess-6');
    void verbs['slcode.new']({ env: ['A=1', 'B=2'] }, { cwd: '/w', tmux: '$3' });
    await new Promise((r) => setTimeout(r, 10));
    const arg7 = JSON.parse(calls.filter((c) => c.startsWith('call w$3 slcode/cards.open ')).at(-1)!.slice('call w$3 slcode/cards.open '.length));
    assert.deepEqual(arg7.spawn.env, ['A=1', 'B=2']);
    exposed.host.started(arg7.key, 'sess-7');
    const k = calls.length;
    await assert.rejects(verbs['slcode.new']({ env: 'SLCODE_DIR=/x' }, { cwd: '/w', tmux: '$3' }), /SLCODE_\* names cannot be given/);
    await assert.rejects(verbs['slcode.new']({ env: 'A' }, { cwd: '/w', tmux: '$3' }), /needs NAME=VALUE/);
    await assert.rejects(verbs['slcode.new']({ env: '1A=x' }, { cwd: '/w', tmux: '$3' }), /bad env name/);
    assert.equal(calls.length, k, '카드를 열지 않는다');
    // --param (ticket slcode-agent-plugin-part-when) — --env 와 같은 줄바꿈 쌍. 이름 오류·대소문자만 다른 이름은 카드를 열기 전에 거절, SLCODE_ 로 시작해도 된다
    void verbs['slcode.new']({ param: 'ORCH_ROLE=worker\nSLCODE_X=1' }, { cwd: '/w', tmux: '$3' });
    await new Promise((r) => setTimeout(r, 10));
    const arg8 = JSON.parse(calls.filter((c) => c.startsWith('call w$3 slcode/cards.open ')).at(-1)!.slice('call w$3 slcode/cards.open '.length));
    assert.deepEqual(arg8.spawn.params, ['ORCH_ROLE=worker', 'SLCODE_X=1']);
    exposed.host.started(arg8.key, 'sess-8');
    const j = calls.length;
    await assert.rejects(verbs['slcode.new']({ param: 'role=a\nROLE=b' }, { cwd: '/w', tmux: '$3' }), /differ only in case/);
    await assert.rejects(verbs['slcode.new']({ param: 'A' }, { cwd: '/w', tmux: '$3' }), /--param needs NAME=VALUE/);
    await assert.rejects(verbs['slcode.new']({ param: 'A-B=x' }, { cwd: '/w', tmux: '$3' }), /bad param name/);
    assert.equal(calls.length, j, '카드를 열지 않는다');
  });
});

// ---- renderer 카드 열기 (ticket slcode-new-card-no-focus, 사용자 2026-10-25) — 요청자 deck 끝에 조용히 붙이기만 하고 포커스를 옮기는 두 번째 열기는 없다
test('renderer cards.open: tmux 요청자면 views.open 한 번(opener·end), 포커스용 다시 열기 없음', async () => {
  const opens: unknown[][] = [];
  let cards: any;
  const noop = () => {};
  const api = {
    main: { call: async () => [] }, notify: noop, storage: { get: async () => ({ 'sess-1': 'sOld' }) },
    expose: (name: string, impl: unknown) => { if (name === 'cards') cards = impl; },
    sidebar: { register: noop, setBadge: noop }, events: { on: noop }, commands: { register: noop },
    views: { open: async (...a: unknown[]) => { opens.push(a); }, post: noop, onMessage: noop, active: () => null },
  };
  (rendererMod.default ?? rendererMod).activate(api);
  await cards.open({ key: 'sNew', spawn: { cwd: '/w' }, tmux: '$3' });
  assert.equal(opens.length, 1);
  assert.deepEqual(opens[0][2], { as: 'card', key: 'sNew', title: 'SLCode', preserve: true, opener: '$3', end: true });
  // 이미 있는 세션 — 같은 key 로 한 번 연다(코어가 있는 카드를 활성화한다)
  await cards.open({ id: 'sess-1', tmux: '$3' });
  assert.equal(opens.length, 2);
  assert.equal((opens[1][2] as { key: string }).key, 'sOld');
  // 사람이 친 slcode new(--focus) — superlite focus 로 연다 (요청자 터미널을 보고 있을 때만 보인다)
  await cards.open({ key: 'sF', spawn: { cwd: '/w' }, tmux: '$3', focus: true });
  assert.deepEqual(opens[2][2], { as: 'card', key: 'sF', title: 'SLCode', preserve: true, opener: '$3', end: true, focus: true });
});

// ---- 폴더를 고르지 않은 새 세션 (ticket slcode-sidebar-new-stuck) — 사이드바 머리 + 와 팔레트는 워크스페이스 폴더의 시작 화면 카드를 연다
function rendererWith(proc: { code: number | null; stdout: string; stderr: string }, os = 'linux') {
  const opens: any[][] = [], notes: string[] = [], ran: string[] = [], commands: Record<string, () => void> = {};
  let onMsg: (m: unknown, from: unknown) => void = () => {};
  const noop = () => {};
  const api = {
    main: { call: async () => [] }, notify: (m: string) => { notes.push(m); }, storage: { get: async () => ({}) }, expose: noop,
    sidebar: { register: noop, setBadge: noop }, events: { on: noop }, commands: { register: (c: { id: string; run: () => void }) => { commands[c.id] = c.run; } },
    platform: async () => ({ os, arch: 'x86_64' }), proc: { run: async (cmd: string) => { ran.push(cmd); return { ...proc, truncated: false }; } },
    views: { open: async (...a: unknown[]) => { opens.push(a); }, post: noop, onMessage: (cb: typeof onMsg) => { onMsg = cb; }, active: () => null },
  };
  (rendererMod.default ?? rendererMod).activate(api);
  return { opens, notes, ran, commands, click: (m: unknown) => onMsg(m, { tabId: null, viewId: 'sessions', slot: 'sidebar' }) };
}
const tick = () => new Promise((r) => setTimeout(r, 10));

test('renderer: 사이드바 머리 + 는 워크스페이스 폴더의 시작 화면 카드를 연다 (프로필 출력이 앞에 있어도 마지막 줄)', async () => {
  const r = rendererWith({ code: 0, stdout: 'hello from profile\n/w s\n', stderr: '' });
  r.click({ type: 'open' });
  await tick();
  assert.deepEqual(r.ran, ['pwd']);
  assert.equal(r.opens.length, 1);
  assert.equal(r.opens[0][1].start, '/w s');
  assert.equal(r.opens[0][1].spawn, undefined);
  assert.equal(r.opens[0][2].title, 'Start');
});

test('renderer: 팔레트 새 세션도 시작 화면, Windows 는 cd 로 묻는다', async () => {
  const r = rendererWith({ code: 0, stdout: 'C:\\w\r\n', stderr: '' }, 'windows');
  r.commands.new();
  await tick();
  assert.deepEqual(r.ran, ['cd']);
  assert.equal(r.opens[0][1].start, 'C:\\w');
});

test('renderer: 폴더 줄의 + 는 그대로 그 폴더의 새 세션, 폴더를 알지 못하면 카드를 열지 않고 알린다', async () => {
  const ok = rendererWith({ code: 0, stdout: '/w\n', stderr: '' });
  ok.click({ type: 'open', spawn: { cwd: '/f' } });
  await tick();
  assert.deepEqual(ok.ran, []);
  assert.deepEqual(ok.opens[0][1].spawn, { cwd: '/f' });
  const bad = rendererWith({ code: 1, stdout: '', stderr: 'no shell' });
  bad.click({ type: 'open' });
  await tick();
  assert.equal(bad.opens.length, 0);
  assert.deepEqual(bad.notes, ['slcode: no shell']);
});

// ---- 카드 기동 실패 (ticket slcode-sidebar-new-stuck) — 서비스가 응답 전에 끝나면 다시 띄우기를 멈추고 사유를 보인다. 화면은 작은 DOM 흉내로 돌린다
function fakeEl(tag = 'div'): any {
  const el: any = { tag, style: {}, children: [], textContent: '', onclick: null, addEventListener() {}, remove() {}, setAttribute() {} };
  el.append = (...k: any[]) => { el.children.push(...k); };
  el.appendChild = (k: any) => { el.children.push(k); return k; };
  Object.defineProperty(el, 'innerHTML', { set() { el.children = []; }, get: () => '' });
  return el;
}
const textOf = (el: any): string => [el.textContent, ...el.children.map(textOf)].join(' ');
async function mountCard(state: unknown, hostImpl: (method: string, ...a: unknown[]) => unknown = async () => 'cmd', opt: { gone: unknown } = { gone: null }) {
  const opens: any[] = [], notes: string[] = [], failed: unknown[][] = [], sent: unknown[][] = [], reqs: any[] = [], verbs: unknown[][] = [];
  const posts: any[] = [], replace: unknown[][] = [], states: unknown[] = []; // renderer 에 보낸 것, views.open·교체 확정·취소, setState
  const order: string[] = []; // renderer 와 주고받는 차례 — 구독(sub)과 보낸 것(post:<type>)
  let onMsg: (m: unknown) => void = () => {};
  let fromRenderer: (m: unknown) => void = () => {};
  const g = globalThis as any;
  const saved = { document: g.document, window: g.window };
  g.document = { createElement: fakeEl };
  g.window = { addEventListener() {}, removeEventListener() {} };
  const el = fakeEl();
  const ctx = {
    state, card: 'card-1', tabId: 't1', storage: { get: async () => ({}), set: async () => {} },
    post: async (m: any) => { posts.push(m); order.push(`post:${m?.type}`); }, onMessage: (cb: typeof fromRenderer) => { fromRenderer = cb; order.push('sub'); return () => {}; }, setTitle: async () => {}, setIcon: async () => {}, setState: async (v: unknown) => { states.push(v); },
    views: { open: async (...a: unknown[]) => { replace.push(['open', ...a]); } },
    commitReplace: async () => { replace.push(['commit']); }, cancelReplace: async () => { replace.push(['cancel']); }, cancelStaged: async () => { replace.push(['cancelStaged']); },
    // 알림 (ticket slcode-notify-presets) — notes 는 상자에 오를 글만, sent 는 동그라미(preset)·clear 까지 모두
    notify: Object.assign(async (m: string, o?: { preset?: string }) => { sent.push(['notify', m, o]); if (!o?.preset) notes.push(m); }, { clear: async (id?: string) => { sent.push(['clear', id]); } }),
    // lastExit — 꺼진 세션의 마지막 종료 (ticket slcode-flow-superlite-robustness·answered-subagent-revive). 시험이 opt.gone 을 바꾼다
    main: { call: async (_: string, method: string, ...a: unknown[]) => { if (method === 'failed') failed.push(a); if (method === 'lastExit') return opt.gone; return hostImpl(method, ...a); } },
    verbs: { run: async (...a: unknown[]) => { verbs.push(a); } },
    services: {
      onMessage: (_: string, cb: typeof onMsg) => { onMsg = cb; return () => {}; },
      send: async (_: string, m: unknown) => { reqs.push(m); },
      open: async () => { const conn: any = { close: async () => {}, closers: [] as ((e: string | null) => void)[], onClose(cb: (e: string | null) => void) { conn.closers.push(cb); } }; opens.push(conn); return conn; },
    },
  };
  (cardMod.default ?? cardMod).mount(el, ctx);
  await tick();
  return { el, opens, notes, sent, failed, reqs, verbs, opt, posts, order, replace, states, ctx, renderer: (m: unknown) => fromRenderer(m), msg: (m: unknown) => onMsg(m), exit: async (e: string | null = '서비스 종료') => { for (const cb of opens.at(-1).closers) cb(e); await tick(); }, restore: async () => { (cardMod.default ?? cardMod).unmount(); await tick(); g.document = saved.document; g.window = saved.window; } };
}

test('카드: {fatal} 을 내고 끝나면 다시 띄우지 않고 그 오류와 다시 시도를 보인다, slcode.new 동사에도 실패로 알린다', async () => {
  const c = await mountCard({ key: 'k', id: null, spawn: { cwd: '/gone' } });
  try {
    assert.equal(c.opens.length, 1);
    c.msg({ fatal: 'not a folder: /gone' });
    await c.exit();
    await new Promise((r) => setTimeout(r, 1100));
    assert.equal(c.opens.length, 1, '다시 띄우지 않는다');
    assert.match(textOf(c.el), /not a folder: \/gone/);
    assert.match(textOf(c.el), /다시 시도/);
    assert.doesNotMatch(textOf(c.el), /띄우는 중/);
    assert.deepEqual(c.failed, [['k', 'not a folder: /gone']]);
    assert.deepEqual(c.notes, ['slcode: not a folder: /gone']);
  } finally { await c.restore(); }
});

// [restart required] (ticket slcode-card-replace-adopt, 사용자 2026-12-04) — 옛 카드가 자기를 대상으로 숨긴 새 카드를 열고, 새 카드는 소유권을 가져온 뒤 교체를 확정한다
test('카드 핸드오프: 새 카드는 --takeover 로 띄워 hello 뒤 교체를 확정한다', async () => {
  const asked: { takeover?: boolean }[] = [];
  const neu = await mountCard({ key: 'new', id: 's1', takeover: true, from: 'old' }, async (m, a) => { if (m === 'command') asked.push(a as { takeover?: boolean }); return 'cmd'; });
  try {
    assert.equal(asked.at(-1)?.takeover, true);
    assert.deepEqual(neu.replace, [], '붙기 전에는 확정하지 않는다');
    neu.msg({ url: null, id: 's1', sock: '/s' });
    await tick();
    assert.deepEqual(neu.replace, [['commit']]);
    assert.deepEqual(neu.states.at(-1), { key: 'new', id: 's1' }, 'state 의 takeover·from 을 지운다');
    neu.msg({ url: null, id: 's1', sock: '/s' });
    await tick();
    assert.deepEqual(neu.replace, [['commit']], '한 번만');
  } finally { await neu.restore(); }
});

test('카드 핸드오프: 새 카드가 뜨지 못하면 사유를 옛 카드에 보내고 교체를 취소한다 — 옛 카드는 빨간 알림', async () => {
  const neu = await mountCard({ key: 'new', id: 's1', takeover: true, from: 'old' });
  try {
    neu.msg({ fatal: 'no session s1' });
    await neu.exit();
    assert.deepEqual(neu.replace, [['cancel']]);
    assert.deepEqual(neu.posts.filter((m) => m.type === 'handoffFailed'), [{ type: 'handoffFailed', key: 'old', reason: 'no session s1' }]);
    assert.deepEqual(neu.notes, [], '숨긴 카드는 스스로 알리지 않는다');
  } finally { await neu.restore(); }
  const old = await mountCard({ key: 'old', id: 's1' });
  try {
    old.renderer({ type: 'handoffFailed', key: 'old', reason: 'x' });
    assert.deepEqual(old.notes, [], '기다리는 핸드오프가 없으면 무시');
  } finally { await old.restore(); }
});

test('카드: {fatal} 없이 끝나면 한 번 더 띄워 보고, 또 끝나면 --version 의 stderr 를 보인다', async () => {
  const c = await mountCard({ key: 'k', id: null, spawn: { cwd: '/w' } }, async (m) => (m === 'checkUpdate' ? { status: 'failed', reason: 'sh: slcode: not found' } : 'cmd'));
  try {
    await c.exit();
    assert.doesNotMatch(textOf(c.el), /not found/);
    await new Promise((r) => setTimeout(r, 1100));
    assert.equal(c.opens.length, 2, '한 번 더 띄운다');
    await c.exit();
    await new Promise((r) => setTimeout(r, 1100));
    assert.equal(c.opens.length, 2, '그 뒤로는 띄우지 않는다');
    assert.match(textOf(c.el), /sh: slcode: not found/);
  } finally { await c.restore(); }
});

test('카드: --version 이 돌면 일반 문구, 스스로 끊은 연결(reason null)은 실패로 치지 않는다', async () => {
  const c = await mountCard({ key: 'k', id: null, spawn: { cwd: '/w' } }, async (m) => (m === 'checkUpdate' ? { status: 'latest' } : 'cmd'));
  try {
    await c.exit(null);
    assert.equal(c.notes.length, 0);
    await new Promise((r) => setTimeout(r, 1100));
    await c.exit();
    await new Promise((r) => setTimeout(r, 1100));
    await c.exit();
    await tick();
    assert.match(textOf(c.el), /세션을 시작하기 전에 끝났습니다/);
  } finally { await c.restore(); }
});

test('카드: 붙기 전에 사라져 open 이 거절하면 실제 사유를, --version 이 돌면 거절 문구를 보인다', async () => {
  const g = globalThis as any;
  const saved = { document: g.document, window: g.window };
  g.document = { createElement: fakeEl };
  g.window = { addEventListener() {}, removeEventListener() {} };
  for (const [check, want] of [[{ status: 'failed', reason: 'sh: slcode: not found' }, /sh: slcode: not found/], [{ status: 'latest' }, /실행 중이 아니다/]] as const) {
    const el = fakeEl();
    (cardMod.default ?? cardMod).mount(el, {
      state: { key: 'k', id: 'sess-1' }, card: 'c', tabId: 't', storage: { get: async () => ({}), set: async () => {} },
      post: async () => {}, onMessage: () => () => {}, setTitle: async () => {}, setState: async () => {}, notify: Object.assign(async () => {}, { clear: async () => {} }),
      main: { call: async (_: string, m: string) => (m === 'checkUpdate' ? check : m === 'lastExit' ? null : 'cmd') },
      services: { onMessage: () => () => {}, send: async () => {}, open: async () => { throw new Error('실행 중이 아니다: slcode/session'); } },
    });
    await tick();
    assert.match(textOf(el), want);
    (cardMod.default ?? cardMod).unmount();
    await tick();
  }
  g.document = saved.document; g.window = saved.window;
});

test('카드 알림 (ticket slcode-notify-presets): 살아 있으면 idle, 도는 동안 running, 끝남·질문은 상자에, 답하면 질문을, 닫히면 모두 비활성', async () => {
  const c = await mountCard({ key: 'k', id: 'sess-1' });
  const ev = (e: unknown) => c.msg({ event: 'session.event', params: { ev: e } });
  const drain = () => c.sent.splice(0);
  try {
    c.msg({ url: null, id: 'sess-1', sock: '/s' });
    drain();
    ev({ kind: 'session.state', state: 'idle' });
    assert.deepEqual(drain(), [['notify', 'Idle', { preset: 'idle', id: 'idle', duration: 180 }], ['clear', 'running']]);
    ev({ kind: 'session.state', state: 'running' });
    assert.deepEqual(drain(), [['notify', 'Idle', { preset: 'idle', id: 'idle', duration: 180 }], ['notify', 'Running', { preset: 'running', id: 'running', duration: 180 }], ['clear', 'done']]);
    ev({ kind: 'approval.requested', requestId: 'r1', name: 'AskUserQuestion', input: { questions: [{ question: '어느 쪽?' }] } });
    ev({ kind: 'approval.requested', requestId: 'r2', name: 'Bash', input: {} });
    ev({ kind: 'approval.resolved', requestId: 'r1' });
    assert.deepEqual(drain(), [['notify', '어느 쪽?', { color: 'yellow', id: 'ask:r1', keep: true }], ['notify', 'Permission: Bash', { color: 'yellow', id: 'ask:r2', keep: true }], ['clear', 'ask:r1']]);
    // 오류로 멈춘 턴은 같은 id 의 빨간 줄(첫 줄 첫 문장), 중지한 턴은 올리지 않는다 (ticket slcode-turn-error-red-notify)
    for (const end of [
      { ok: false, error: 'API Error: 529 Overloaded. This is a server-side issue, usually temporary.\nmore', interrupted: false },
      { ok: false, error: 'Invalid API key · Fix external API key', errorKind: 'auth', interrupted: false },
      { ok: false, error: null, interrupted: true }, { ok: true, interrupted: true }, { ok: true, interrupted: false },
    ]) ev({ kind: 'turn.end', ...end });
    ev({ kind: 'session.state', state: 'idle' });
    assert.deepEqual(drain(), [
      ['notify', 'Error: API Error: 529 Overloaded', { color: 'red', id: 'done' }], ['notify', 'Error: Invalid API key · Fix external API key', { color: 'red', id: 'done' }],
      ['notify', 'Finished', { color: 'green', id: 'done' }], ['notify', 'Idle', { preset: 'idle', id: 'idle', duration: 180 }], ['clear', 'running']]);
    c.msg({ event: 'session.closed', params: {} });
    assert.deepEqual(drain(), [['clear', undefined]]);
  } finally { await c.restore(); }
});

test('카드 알림 (ticket slcode-attach-pending-approval-dot): 붙을 때 이미 기다리는 요청마다 노란 알림을 같은 id 로 다시 보낸다', async () => {
  const c = await mountCard({ key: 'k', id: 'sess-1' });
  try {
    c.msg({ url: null, id: 'sess-1', sock: '/s' });
    await tick();
    const attach = c.reqs.find((m) => m.method === 'session.attach');
    assert.ok(attach, '세션에 붙는다');
    c.sent.splice(0);
    c.msg({ id: attach.id, result: { info: { state: 'idle', title: 't' }, queue: [], pending: [
      { requestId: 'r1', name: 'AskUserQuestion', input: { questions: [{ question: '어느 쪽?' }] } },
      { requestId: 'r2', name: 'Bash', input: {} },
    ] } });
    await tick();
    const asks = c.sent.filter((s) => s[0] === 'notify' && (s[2] as any)?.color === 'yellow');
    assert.deepEqual(asks, [['notify', '어느 쪽?', { color: 'yellow', id: 'ask:r1', keep: true }], ['notify', 'Permission: Bash', { color: 'yellow', id: 'ask:r2', keep: true }]]);
  } finally { await c.restore(); }
});

test('카드: hello 를 본 서비스가 끝나면 지금처럼 다시 붙는다', async () => {
  const c = await mountCard({ key: 'k', id: 'sess-1' });
  try {
    c.msg({ url: null, id: 'sess-1', sock: '/s' });
    await tick();
    await c.exit();
    await new Promise((r) => setTimeout(r, 1100));
    assert.equal(c.opens.length, 2, '다시 띄운다');
    assert.equal(c.notes.length, 0);
    assert.doesNotMatch(textOf(c.el), /준비하지 못했습니다/);
  } finally { await c.restore(); }
});

// ---- 일부러 닫은 세션은 카드가 스스로 다시 띄우지 않는다 (ticket slcode-flow-superlite-robustness, 사용자 2026-12-01) — land 한 팀원이 새로고침·새 창·연결 복구 때 되살아났다
test('카드: 일부러 닫힌 세션이면 뜰 때 서비스를 띄우지 않고 닫힌 카드와 닫기 요청을 보인다', async () => {
  const c = await mountCard({ key: 'k', id: 'sess-1' }, undefined, { gone: { title: 'w1', exit: 'closed by client' } });
  try {
    assert.equal(c.opens.length, 0, '띄우지 않는다');
    assert.match(textOf(c.el), /세션이 닫혔습니다/);
    assert.deepEqual(c.verbs, [['card.close', ['t1']]]);
  } finally { await c.restore(); }
});
test('카드: 끊긴 동안 일부러 닫힌 세션은 다시 붙지 않고 닫기 요청을 건다', async () => {
  const c = await mountCard({ key: 'k', id: 'sess-1' });
  try {
    c.msg({ url: null, id: 'sess-1', sock: '/s' });
    await tick();
    c.opt.gone = { title: 'w1', exit: 'closed by client' };
    await c.exit();
    await new Promise((r) => setTimeout(r, 1100));
    assert.equal(c.opens.length, 1, '다시 띄우지 않는다');
    assert.deepEqual(c.verbs, [['card.close', ['t1']]]);
  } finally { await c.restore(); }
});
// 답하고 닫힌 서브에이전트(answered)·판정을 내고 닫힌 flow 팀원(decided)도 일부러 끝났다 — superlite 재시작 때 카드가 다시 붙으며 되살아나 idle 로 남았다 (ticket answered-subagent-revive)
test('카드: 마지막 종료가 answered·decided 면 closed by client 처럼 띄우지 않고 닫기 요청, 그 밖의 종료(owner gone·signal·벤더 죽음·모름)는 지금처럼 띄운다', async () => {
  for (const [exit, revive] of [['answered', false], ['decided', false], ['owner gone', true], ['signal', true], ['vendor process ended', true], [null, true]] as const) {
    const c = await mountCard({ key: 'k', id: 'sess-1' }, undefined, { gone: { title: 'w1', exit } });
    try {
      assert.equal(c.opens.length, revive ? 1 : 0, `${exit}: ${revive ? '띄운다' : '띄우지 않는다'}`);
      assert.deepEqual(c.verbs, revive ? [] : [['card.close', ['t1']]], `${exit}: 닫기 요청`);
    } finally { await c.restore(); }
  }
});
test('카드: 세션이 일부러 끝나면(session.closed 의 closed by client·answered·decided) 닫기 요청을 걸고, 벤더가 죽은 것은 남긴다', async () => {
  for (const [reason, close] of [['closed by client', true], ['answered', true], ['decided', true], ['vendor process ended', false], ['owner gone', false]] as const) {
    const c = await mountCard({ key: 'k', id: 'sess-1' });
    try {
      c.msg({ url: null, id: 'sess-1', sock: '/s' });
      await tick();
      c.msg({ event: 'session.closed', params: { reason } });
      await tick();
      assert.deepEqual(c.verbs, close ? [['card.close', ['t1']]] : [], reason);
    } finally { await c.restore(); }
  }
});
test('main lastExit: 꺼진 세션이면 {title, exit} — 켜져 있거나 없는 세션, 닫힌 뒤 누가 열라고 했으면(want) null', async () => {
  const all = JSON.stringify([
    { id: 'gone', title: 'w1', live: false, exit: 'closed by client', closedAt: Date.now() - 1000 },
    { id: 'live', title: 'w2', live: true },
    { id: 'died', title: 'w3', live: false, exit: 'vendor process ended', closedAt: 5 },
    { id: 'old', title: 'w4', live: false, exit: null, closedAt: null },
  ]);
  await withMain({ 'plugin.json': PLUGIN_JSON }, { settings: { bin: '/opt/slcode' }, run: (c) => (c.includes(' list --json --all') ? { code: 0, stdout: all, stderr: '' } : undefined) }, async ({ exposed, calls }) => {
    const h = exposed.host;
    assert.deepEqual(await Promise.all(['gone', 'live', 'died', 'old', 'none'].map((id) => h.lastExit(id))),
      [{ title: 'w1', exit: 'closed by client' }, null, { title: 'w3', exit: 'vendor process ended' }, { title: 'w4', exit: null }, null]);
    assert.equal(calls.filter((c) => c.includes(' list --json --all')).length, 1, '한꺼번에 물으면 목록은 한 번');
    h.want('gone');
    assert.equal(await h.lastExit('gone'), null, '닫힌 뒤에 열라고 했다');
  });
});
test('main closeTeammate: 부모가 있는 살아 있는 세션만 close --force — 부모 없는 세션·꺼진 세션은 두고, adopt 는 같은 팀원을 30초에 한 번만 (slcode.resume --parent 도 같은 표)', async () => {
  const live = JSON.stringify([{ id: 'w1', live: true, parent: { id: 'lead', kind: 'child' } }, { id: 'solo', live: true, parent: null }]);
  const calls = await withMain({ 'plugin.json': PLUGIN_JSON }, { settings: { bin: '/opt/slcode' }, tmuxWin: true, run: (c) => (c.includes(' list --json') ? { code: 0, stdout: live, stderr: '' } : undefined) }, async ({ exposed, verbs }) => {
    const h = exposed.host;
    await h.closeTeammate('w1'); await h.closeTeammate('solo'); await h.closeTeammate('gone');
    assert.equal(h.adopt('w9'), true); assert.equal(h.adopt('w9'), false);
    assert.equal(await verbs['slcode.resume']({ id: 'w9', parent: 'lead' }, { cwd: '/w', tmux: '$3' }), 'w9');
    assert.equal(await verbs['slcode.resume']({ id: 'w8', parent: 'lead' }, { cwd: '/w', tmux: '$3' }), 'w8');
    assert.equal(h.adopt('w8'), false, 'team new 가 방금 열었다');
  });
  assert.deepEqual(calls.filter((c) => c.includes(' close ')), ["proc /opt/slcode close 'w1' --force"]);
  assert.ok(!calls.some((c) => c.includes('cards.open {"id":"w9"')), '창이 먼저 연 팀원은 또 열지 않는다');
  assert.ok(calls.includes('call w$3 slcode/cards.open {"id":"w8","tmux":"$3","parent":"lead"}'));
});
test('renderer: 카드 없는 살아 있는 팀원은 갓 떴어도 리더 카드 아래에 조용히 연다 — flow 팀원 노드·카드가 있는 팀원·리더 카드가 없는 팀원은 두고, 사용자가 제거한 카드의 팀원은 닫는다', async () => {
  const opens: any[][] = [], hostCalls: unknown[][] = [];
  const store: Record<string, any> = { owners: { lead: 'kLead' }, cards: { has: 'card-has' } };
  let onMsg: (m: any, from: any) => void = () => {}, onRemoved: (ev: any) => void = () => {};
  const noop = () => {};
  const now = 1_000_000;
  const rows = [
    { id: 'lead', createdAt: 1, parent: null },
    { id: 'lost', createdAt: now - 60e3, parent: { id: 'lead', kind: 'child' } },
    { id: 'young', createdAt: now - 1e3, parent: { id: 'lead', kind: 'child' } },
    { id: 'node', createdAt: now - 60e3, parent: { id: 'lead', kind: 'child' }, flowNode: 'review' },
    { id: 'has', createdAt: now - 60e3, parent: { id: 'lead', kind: 'child' } },
    { id: 'orphan', createdAt: now - 60e3, parent: { id: 'nocard', kind: 'child' } },
  ];
  const api = {
    main: { call: async (_: string, method: string, ...a: unknown[]) => { hostCalls.push([method, ...a]); return method === 'sidebar' ? { now, rows } : method === 'adopt' ? true : []; } },
    notify: noop, storage: { get: async (k: string) => store[k], set: async (k: string, v: unknown) => { store[k] = v; } }, expose: noop,
    sidebar: { register: noop, setBadge: noop }, events: { on: (_: unknown, cb: typeof onRemoved) => { onRemoved = cb; } }, commands: { register: noop },
    services: { list: async () => [] },
    views: { open: async (...a: unknown[]) => { opens.push(a); }, post: noop, onMessage: (cb: typeof onMsg) => { onMsg = cb; }, active: () => null },
  };
  (rendererMod.default ?? rendererMod).activate(api);
  await tick();
  assert.equal(opens.length, 0, '리더 카드가 아직 이 창에 없다');
  onMsg({ type: 'tab', key: 'kLead' }, { tabId: 'tLead' });
  onMsg({ type: 'count' }, { tabId: 'tLead' });
  await tick();
  // 갓 뜬 팀원도 기다리지 않는다 — team new 와는 main 의 adopt 표가 하나를 고른다 (ticket teammate-card-adopt-trigger)
  assert.deepEqual(opens.map((o) => [o[1].id, o[2].opener, o[2].child]), [['lost', 'tLead', true], ['young', 'tLead', true]]);
  assert.ok(hostCalls.some((c) => c[0] === 'want' && c[1] === 'lost'));
  // 카드 화면이 세션 id 를 알리면 기록한다 — 그 뒤로는 다시 열지 않는다
  onMsg({ type: 'known', id: 'lost', key: 'kLost', owner: 'card-lost' }, { tabId: 'tLost' });
  onMsg({ type: 'known', id: 'young', key: 'kYoung', owner: 'card-young' }, { tabId: 'tYoung' });
  await tick();
  assert.equal(store.cards.lost, 'card-lost'); assert.equal(store.owners.lost, 'kLost');
  onMsg({ type: 'count' }, { tabId: 'tLead' });
  await tick();
  assert.equal(opens.length, 2);
  // 사용자가 카드를 제거 — 그 세션을 닫으라고 main 에, 기록은 지운다. 교체(replaced)로 사라진 카드는 닫지 않는다
  onRemoved({ kind: 'card.removed', card: 'card-lost', pluginId: 'slcode', reason: 'close' });
  onRemoved({ kind: 'card.removed', card: 'card-has', pluginId: 'slcode', reason: 'replaced' });
  await tick();
  assert.deepEqual(hostCalls.filter((c) => c[0] === 'closeTeammate'), [['closeTeammate', 'lost']]);
  assert.equal(store.cards.lost, undefined); assert.equal(store.cards.has, 'card-has');
});

// ---- renderer 와 카드가 함께 뜰 때 (ticket teammate-card-group-after-restart) — superlite 는 renderer 가 듣기 전에 온 카드의 메시지를 버리고 두 프레임의 메시지를
// 섞어 처리한다. 저마다 구독한 뒤에 보내야 카드의 tab 이 닿거나 renderer 의 hello 가 닿아 tabs 에 리더 카드가 남는다
test('renderer: 구독한 뒤 떠 있는 카드에 hello 를 보낸다 — 그 답 tab 으로 리더 카드를 찾아 팀원 카드를 그 아래에 묶는다', async () => {
  const order: string[] = [], opens: any[][] = [];
  let onMsg: (m: any, from: any) => void = () => {}, cards: any;
  const noop = () => {};
  const api = {
    main: { call: async () => [] }, notify: noop, storage: { get: async (k: string) => (k === 'owners' ? { lead: 'kLead' } : {}) },
    expose: (name: string, impl: unknown) => { if (name === 'cards') cards = impl; },
    sidebar: { register: noop, setBadge: noop }, events: { on: noop }, commands: { register: noop }, services: { list: async () => [] },
    views: { open: async (...a: unknown[]) => { opens.push(a); }, post: (m: any) => { order.push(`post:${m.type}`); }, onMessage: (cb: typeof onMsg) => { onMsg = cb; order.push('sub'); }, active: () => null },
  };
  (rendererMod.default ?? rendererMod).activate(api);
  const sub = order.indexOf('sub'), hello = order.indexOf('post:hello');
  assert.ok(sub >= 0 && hello > sub, `구독 뒤에 hello: ${order.join(' ')}`);
  onMsg({ type: 'tab', key: 'kLead' }, { tabId: 'tLead' }); // 카드의 답
  await cards.open({ id: 'mate', parent: 'lead' });
  assert.deepEqual(opens.map((o) => [o[1].id, o[2].opener, o[2].child]), [['mate', 'tLead', true]]);
});
// ---- 팀원이 생긴 순간 (ticket teammate-card-adopt-trigger) — 리더 core 의 session.children 에 처음 보는 팀원이 있으면 renderer 에 count 를 부탁해 adopt 가 돈다.
// 팀원의 상태·승인만 바뀐 방송, 다른 세션의 방송에는 부탁하지 않는다
test('카드: session.children 에 처음 보는 팀원이 오면 renderer 에 count 를 부탁한다', async () => {
  const card = await mountCard({ key: 'kLead', id: 's1' });
  const counts = () => card.posts.filter((m) => m.type === 'count').length;
  const kid = (id: string, state = 'idle') => ({ id, title: null, state, pending: [] });
  const before = counts();
  card.msg({ event: 'session.children', params: { id: 's1', children: [kid('w1')] } });
  assert.equal(counts(), before + 1, '새 팀원');
  card.msg({ event: 'session.children', params: { id: 's1', children: [kid('w1', 'running')] } });
  card.msg({ event: 'session.children', params: { id: 'other', children: [kid('w9')] } });
  assert.equal(counts(), before + 1, '상태만 바뀐 방송·다른 세션의 방송');
  card.msg({ event: 'session.children', params: { id: 's1', children: [kid('w1'), kid('w2')] } });
  assert.equal(counts(), before + 2, '또 새 팀원');
  await card.restore();
});
test('카드: 구독한 뒤 tab 을 알리고, renderer 의 hello 에 tab 으로 다시 답한다', async () => {
  const card = await mountCard({ key: 'kLead', id: 's1' });
  const sub = card.order.indexOf('sub'), tab = card.order.indexOf('post:tab');
  assert.ok(sub >= 0 && tab > sub, `구독 뒤에 tab: ${card.order.join(' ')}`);
  card.renderer({ type: 'hello' });
  assert.deepEqual(card.posts.filter((m) => m.type === 'tab'), [{ type: 'tab', key: 'kLead' }, { type: 'tab', key: 'kLead' }]);
  await card.restore();
});

// ---- 승인 요청은 카드 알림으로만 (사용자 2026-10-24) — main 은 승인 알림을 받지도 띄우지도 않는다
test('main host: approval 이 없다', async () => {
  await withMain({ 'plugin.json': PLUGIN_JSON }, {}, async ({ exposed }) => { assert.equal(exposed.host.approval, undefined); });
});

// ---- 다른 플러그인용 exports (ticket slcode-close-mail-verbs, 사용자 2026-10-24) — plugins.get('slcode').close·mail
const BIN = '/opt/slcode'; // 설정 bin 은 셸에 그대로
const rows = (live: boolean) => JSON.stringify([{ id: 'w1', live }, { id: 'other', live: true }]);

test('exports.close: 켜진 세션은 slcode close 뒤 메인 창부터 카드가 있는 창을 찾을 때까지 closeCard, 결과 {ok, card}', async () => {
  const calls = await withMain({ 'plugin.json': PLUGIN_JSON }, { settings: { bin: '/opt/slcode' }, run: (c) => (c.includes(' list --json --all') ? { code: 0, stdout: rows(true), stderr: '' } : undefined), windows: { wa: false, wmain: false, wb: true, wc: true } }, async ({ exports }) => {
    assert.deepEqual(await exports.close('w1'), { ok: true, card: true });
  });
  assert.ok(calls.includes(`proc ${BIN} close 'w1'`));
  const asked = calls.filter((c) => c.includes('closeCard')).map((c) => c.split(' ')[1]);
  assert.deepEqual(asked, ['wmain', 'wa', 'wb'], '메인 창이 먼저, 닫기 요청은 한 창에만');
});

test('exports.close: 이미 꺼진 세션은 close 없이 성공(already) — 카드 닫기 요청은 건다, 카드를 연 창이 없으면 card false', async () => {
  const calls = await withMain({ 'plugin.json': PLUGIN_JSON }, { settings: { bin: '/opt/slcode' }, run: (c) => (c.includes(' list --json --all') ? { code: 0, stdout: rows(false), stderr: '' } : undefined), windows: { wa: true } }, async ({ exports }) => {
    assert.deepEqual(await exports.close('w1'), { ok: true, already: true, card: true });
  });
  assert.ok(!calls.some((c) => c.includes(' close ')));
  await withMain({ 'plugin.json': PLUGIN_JSON }, { settings: { bin: '/opt/slcode' }, run: (c) => (c.includes(' list --json --all') ? { code: 0, stdout: rows(false), stderr: '' } : undefined) }, async ({ exports }) => {
    assert.deepEqual(await exports.close('w1'), { ok: true, already: true, card: false });
  });
});

test('exports.close: 없는 세션·close 실패는 reject', async () => {
  await withMain({ 'plugin.json': PLUGIN_JSON }, { settings: { bin: '/opt/slcode' }, run: (c) => (c.includes(' list --json --all') ? { code: 0, stdout: rows(true), stderr: '' } : c.includes(' close ') ? { code: 1, stdout: '', stderr: '[slcode] boom\n' } : undefined) }, async ({ exports }) => {
    await assert.rejects(exports.close('nope'), /^Error: no session nope$/);
    await assert.rejects(exports.close('w1'), /\[slcode\] boom/);
  });
});

test('exports.list: slcode list (live 만, 설정 dir) 의 행을 그대로 돌려준다, 실패는 stderr 로 reject (ticket slcode-plugin-list-reveal-export)', async () => {
  const live = JSON.stringify([{ id: 'w1', state: 'idle', live: true }]);
  const calls = await withMain({ 'plugin.json': PLUGIN_JSON }, { settings: { bin: '/opt/slcode', dir: '/d' }, run: (c) => (c.endsWith(" list --json --dir '/d'") ? { code: 0, stdout: live, stderr: '' } : undefined) }, async ({ exports }) => {
    assert.deepEqual(await exports.list(), [{ id: 'w1', state: 'idle', live: true }]);
  });
  assert.deepEqual(calls.filter((c) => c.startsWith('proc ')), [`proc ${BIN} list --json --dir '/d'`], '--all 없이, 캐시 없이 한 번');
  await withMain({ 'plugin.json': PLUGIN_JSON }, { settings: { bin: '/opt/slcode' }, run: () => ({ code: 1, stdout: '', stderr: 'boom\n' }) }, async ({ exports }) => {
    await assert.rejects(exports.list(), /^Error: boom$/);
  });
});

test('exports.open: 둘째 인자 없으면 {id} 만, {reveal: true} 면 reveal 을 함께 메인 창 cards.open 에', async () => {
  const calls = await withMain({ 'plugin.json': PLUGIN_JSON }, { settings: { bin: '/opt/slcode' } }, async ({ exports }) => {
    await exports.open('w1');
    await exports.open('w2', { reveal: true });
    await exports.open('w3', { reveal: false });
  });
  assert.deepEqual(calls.filter((c) => c.startsWith('call ')), [
    'call wmain slcode/cards.open {"id":"w1"}',
    'call wmain slcode/cards.open {"id":"w2","reveal":true}',
    'call wmain slcode/cards.open {"id":"w3"}',
  ]);
});

test('exports.mail: slcode mail --from <from> -- <to> <text> (따옴표·대시로 시작하는 본문), 출력 {id, to}; 실패는 stderr 로 reject', async () => {
  const calls = await withMain({ 'plugin.json': PLUGIN_JSON }, { settings: { bin: '/opt/slcode', dir: '/d' }, run: (c) => (c.includes(" 'gone' ") ? { code: 1, stdout: '', stderr: '[slcode] no session gone\n' } : c.includes(' mail') ? { code: 0, stdout: '{"id":"m1","to":"orch-id"}', stderr: '' } : undefined) }, async ({ exports }) => {
    assert.deepEqual(await exports.mail({ to: 'orch', text: "--done: it's ok", from: 'w1' }), { id: 'm1', to: 'orch-id' });
    assert.deepEqual(await exports.mail({ to: 'orch', text: 'hi' }), { id: 'm1', to: 'orch-id' });
    await assert.rejects(exports.mail({ to: 'gone', text: 'x', from: 'w1' }), /no session gone/);
    await assert.rejects(exports.mail({ to: 'orch' }), /mail needs \{to, text\}/);
  });
  assert.ok(calls.includes(`proc ${BIN} mail --from 'w1' --dir '/d' -- 'orch' '--done: it'\\''s ok'`));
  assert.ok(calls.includes(`proc ${BIN} mail --dir '/d' -- 'orch' 'hi'`), 'from 이 없으면 CLI 가 unknown');
});
