// 세션 탭 프롬프트 칸 항목의 영향 (ticket slcode-session-config-session-tab 2차) — 문단·줄 견주기(units.ts), 그리고 실제 claude CLI 를 가짜 Messages API 로 돌려(가짜 키, 비용 없음)
// session.unitEffect 가 항목을 뒤집었을 때 들어가고 빠지는 글을 주는지, 받아 둔 미리 보기 뒤에 바뀐 글이 줄로만 섞이는지, 디스크에 아무것도 남기지 않는지 본다.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { effect, join, pieces, slcodeSection } from '../src/units.ts';

const tmp = (p: string) => fs.mkdtempSync(path.join(os.tmpdir(), `slcode-un-${p}-`));

test('pieces·effect·join: 문단으로 나눠 한쪽에만 있는 것을 찾고, 같은 곳의 이어진 문단을 묶는다', () => {
  const on = pieces({ system: ['A\n\nB\n\nC'], tools: [{ name: 'Bash', description: 'run\n\ngit tips', params: [['bg', 'background']] }], context: ['ctx'] });
  const off = pieces({ system: ['A\n\nC'], tools: [{ name: 'Bash', description: 'run', params: [] }], context: ['ctx\n\nextra'] });
  const e = effect(on, off);
  assert.deepEqual(join(e.on), [{ where: 'system', text: 'B' }, { where: 'tool:Bash', text: 'git tips\n\nbg: background' }]);
  assert.deepEqual(join(e.off), [{ where: 'context', text: 'extra' }]);
  // 같은 글이 두 번이면 수만큼 짝을 지운다
  assert.deepEqual(effect(pieces({ system: ['X\n\nX'], tools: [], context: [] }), pieces({ system: ['X'], tools: [], context: [] })).on, [{ where: 'system', text: 'X' }]);
  // 과금 표지는 요청마다 cch·cc_prompt_id 가 달라 견주지 않는다
  const bill = (cch: string) => `x-anthropic-billing-header: cc_version=2.1.322.aaf; cc_entrypoint=sdk-ts; cch=${cch}; cc_prompt_id=${cch}-id; cc_turn_origin=sdk;`;
  assert.deepEqual(effect(pieces({ system: [bill('aaaaa'), 'A\n\nB'], tools: [], context: [] }), pieces({ system: [bill('bbbbb'), 'A'], tools: [], context: [] })), { on: [{ where: 'system', text: 'B' }], off: [] });
});

test('effect: 같은 곳에 양쪽 다 남은 문단은 줄로 다시 견줘 다른 줄만 남긴다 (ticket unit-preview-skill-list-noise)', () => {
  const list = (...xs: string[]) => ['The following skills are available:', xs.map((x) => `- ${x}: about ${x}`).join('\n')].join('\n\n');
  const on = pieces({ system: ['A'], tools: [], context: [list('a', 'b', 'c', 'd')] });
  const off = pieces({ system: ['A'], tools: [], context: [list('a', 'c', 'd', 'e')] });
  assert.deepEqual(effect(on, off), { on: [{ where: 'context', text: '- b: about b' }], off: [{ where: 'context', text: '- e: about e' }] });
  // 한쪽에만 있는 곳의 문단은 통째로 — 줄로 나누지 않는다
  assert.deepEqual(effect(pieces({ system: ['A\n\nB1\nB2'], tools: [], context: [list('a')] }), pieces({ system: ['A'], tools: [], context: [list('a')] })), { on: [{ where: 'system', text: 'B1\nB2' }], off: [] });
  // git 상태의 받을 때마다 바뀌는 문단은 양쪽에 다 있으면 견주지 않고, 한쪽에만 있으면(claude.git) 그대로 (사용자 2026-12-11)
  const git = (head: string, st: string) => `# gitStatus\nsnapshot\n\nCurrent branch: ${head}\n\nMain branch (you will usually use this for PRs): main\n\nStatus:\n${st}\n\nRecent commits:\n${head}1 one\n${head}0 zero`;
  assert.deepEqual(effect(pieces({ system: ['A'], tools: [], context: [git('a', '(clean)'), 'X'] }), pieces({ system: ['A'], tools: [], context: [git('b', 'M f.ts')] })), { on: [{ where: 'context', text: 'X' }], off: [] });
  assert.deepEqual(join(effect(pieces({ system: ['A'], tools: [], context: [git('a', '(clean)')] }), pieces({ system: ['A'], tools: [], context: [] })).on).map((p) => p.text), [git('a', '(clean)')]);
  // 줄이 모두 다른 문단에 있으면(문단만 다시 나뉜 것) 남기지 않는다
  assert.deepEqual(effect(pieces({ system: ['X\nY'], tools: [], context: [] }), pieces({ system: ['X\n\nY'], tools: [], context: [] })), { on: [], off: [] });
});

test('slcodeSection: SLCODE_PROMPT 의 절 하나', () => {
  assert.match(slcodeSection('slcode display'), /^# slcode display\n[\s\S]*must be a link[\s\S]*%20\. Backticks/);
  assert.match(slcodeSection('slcode flow'), /^# slcode flow\n/);
  assert.equal(slcodeSection('nope'), '');
  assert.equal(slcodeSection('slcode flows', '# slcode agent: a\nx\n\n# slcode flows\n- w: work\n\n# slcode subagents and teammates\ny'), '# slcode flows\n- w: work');
});

/** 파일 안의 Claude 테스트가 같이 쓴다 — core 는 처음 불러올 때의 env(ANTHROPIC_BASE_URL 포함)를 벤더 env 로 쥔다(core.ts SDK_ENV) */
let shared: ReturnType<typeof fakeApi> | null = null;
const sharedApi = () => (shared ??= fakeApi());
after(async () => { if (shared) { const a = await shared; a.srv.close(); a.srv.closeAllConnections(); } });

/** Messages API 흉내 — 세션이 띄울 때 묻는 곳. 미리 보기는 core 가 따로 가짜 API 를 띄운다 */
async function fakeApi() {
  const sse = [
    ['message_start', { type: 'message_start', message: { id: 'm', type: 'message', role: 'assistant', model: 'x', content: [], stop_reason: null, usage: { input_tokens: 1, output_tokens: 1 } } }],
    ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } }],
    ['message_stop', { type: 'message_stop' }],
  ].map(([e, d]) => `event: ${e}\ndata: ${JSON.stringify(d)}\n\n`).join('');
  const reqs: { system: string[]; tools: string[] }[] = [];
  const srv = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      try { const j = JSON.parse(body); if (Array.isArray(j.system) && j.tools?.length) reqs.push({ system: j.system.map((x: { text?: string }) => x.text ?? ''), tools: j.tools.map((t: { name?: string }) => t.name ?? '') }); } catch { /* 본문이 아니다 */ }
      if (req.url?.startsWith('/v1/messages') && !req.url.includes('count_tokens')) { res.writeHead(200, { 'content-type': 'text/event-stream' }).end(sse); }
      else res.writeHead(200, { 'content-type': 'application/json' }).end(req.url?.includes('count_tokens') ? '{"input_tokens":5}' : '{}');
    });
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
  return { srv, reqs, url: `http://127.0.0.1:${(srv.address() as { port: number }).port}` };
}

test('claude: session.units 는 지금 값을, session.unitEffect 는 항목 하나를 뒤집었을 때 들어가고 빠지는 글을 줄까지 견줘 준다', { timeout: 240000 }, async () => {
  const api = await sharedApi();
  const saved = { ...process.env };
  const home = tmp('home'), dir = tmp('state'), work = tmp('work');
  for (const k of Object.keys(process.env)) if (k.startsWith('CLAUDE') || k.startsWith('ANTHROPIC')) delete process.env[k];
  Object.assign(process.env, { HOME: home, ANTHROPIC_API_KEY: 'sk-ant-api03-FAKEKEYFAKEKEY', ANTHROPIC_BASE_URL: api.url, SLCODE_GRACE_SECS: '1' });
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(home, '.claude/CLAUDE.md'), '# mine\nUSER-MD-BODY\n');
  fs.writeFileSync(path.join(work, 'CLAUDE.md'), 'PROJECT-MD-BODY\n');
  const { runCore } = await import('../src/core.ts');
  const { connectSession } = await import('../src/client.ts');
  type Eff = { now: boolean | string | null; on: { where: string; text: string }[]; off: { where: string; text: string }[] };
  // 세션을 연 뒤 추가한 사용자 스킬도 미리 보기에 들어오도록 시작 시점의 허용 목록을 쓰지 않는다.
  await (await import('../src/profiles.ts')).addProfile('reads', 'default', dir, ['claude.user=on', 'claude.project=on', 'claude.builtin-skills=on']);
  const open = async () => {
    const h = await runCore({ dir, cwd: work, permissionMode: 'bypassPermissions', profile: 'reads' });
    const c = await connectSession(h.sock);
    await c.request('core.own', { pid: process.pid });
    await c.request('session.attach', { id: h.session.id });
    return { h, c, id: h.session.id, eff: (unit: string) => c.request('session.unitEffect', { id: h.session.id, unit }) as Promise<Eff> };
  };
  const s = await open();
  try {
    // 지금 값은 글을 받지 않고 — slcode 는 auto memory 를 늘 끈다, 프로필 default 는 slcode 와 겹치는 Claude 도구를 막는다 (ticket slcode-profile-builtin-revamp)
    const { units } = await s.c.request('session.units', { id: s.id }) as { units: Record<string, boolean> };
    assert.equal(Object.keys(units).length, 61, '표의 38 + default 가 막는 도구 줄 13 + 끄는 스킬 줄 10');
    assert.equal(units['slcode.autoContextFiles'], true);
    assert.equal(units['claude.memory'], false);
    assert.equal(units['claude.featureFlags'], false, 'default 는 원격 기능 플래그를 끈다 (사용자 2026-12-10)');
    assert.deepEqual([units['claude.agent'], units['claude.workflow'], units['claude.tool:SendMessage'], units['claude.tool:EnterWorktree'], units['slcode.tools'], units['slcode.pin']], [false, false, false, false, true, true]);
    // 기능 무리 — 켜는 env(할 일 도구)는 꺼져 있고, 설정 키는 기본값
    assert.equal(units['claude.todo'], false);
    assert.equal(units['claude.hooks'], true);
    assert.equal(units['claude.autoCompact'], true);
    assert.equal(units['claude.git'], true);
    assert.equal(units['claude.userMd'], true);
    assert.equal(units['slcode.display'], true);
    // 지침 파일 삽입 — default 를 복사한 프로필은 CLAUDE.md 우선. slcode 가 싣는 글 그대로 (ticket profile-default-trim). 자리는 대화 맥락 (ticket instructions-as-reminder)
    assert.equal(units['claude.contextFiles'], 'claude-first');
    const ctx = await s.eff('claude.contextFiles');
    assert.equal(ctx.now, 'claude-first');
    assert.ok(ctx.on.length === 1 && ctx.on[0].where === 'context' && ctx.on[0].text.startsWith('Contents of ') && ctx.on[0].text.includes('PROJECT-MD-BODY'), JSON.stringify(ctx.on));
    assert.ok(!ctx.on[0].text.includes('USER-MD-BODY'), '사용자 설정을 읽으면 사용자 지침은 Claude Code 가 읽는다');
    // slcode 절은 글 그대로 — Claude Code 를 돌리지 않는다
    const disp = await s.eff('slcode.display');
    assert.equal(disp.now, true);
    assert.deepEqual(disp.on.map((p) => p.where), ['system']);
    assert.match(disp.on[0].text, /^# slcode display/);
    // flow 목록 절은 팀 지시 안에 있지만 따로 — 팀 지시 전체에는 들어가지 않는다
    const flows = await s.eff('slcode.flows'), team = await s.eff('slcode.team');
    assert.ok(flows.on.every((p) => /^# slcode flows\n/.test(p.text)), JSON.stringify(flows.on));
    assert.ok(!team.on.some((p) => p.text.includes('# slcode flows')));
    // auto memory 는 slcode 가 늘 끈다 — 켜면 system 에 # Memory 절이 들어간다
    const mem = await s.eff('claude.memory');
    assert.equal(mem.now, false);
    assert.ok(mem.on.some((p) => p.where === 'system' && /# (auto )?memory/i.test(p.text)), JSON.stringify(mem.on.map((p) => p.text.slice(0, 40))));
    // 사용자 CLAUDE.md 는 켜져 있다 — 끄면 첫 메시지에서 빠진다
    const md = await s.eff('claude.userMd');
    assert.equal(md.now, true);
    assert.ok(md.on.some((p) => p.where === 'context' && p.text.includes('USER-MD-BODY')));
    assert.ok(!md.off.some((p) => p.text.includes('USER-MD-BODY')));
    // 하위 에이전트를 막으면 Agent 도구가 빠진다 (disallowedTools) — default 는 막는다
    const agent = await s.eff('claude.agent');
    assert.equal(agent.now, false);
    assert.ok(agent.on.some((p) => p.where === 'tool:Agent'), JSON.stringify(agent.on.map((p) => p.where)));
    // 미리 보기를 받아 둔 뒤 설정과 상관없이 바뀐 글(claude.ai 동기화 스킬이 들고 나는 것 같은)은 섞이지만, 스킬 목록 전체가 아니라 그 줄만 보인다 (ticket unit-preview-skill-list-noise)
    await s.c.request('session.promptPreview', { id: s.id });
    fs.mkdirSync(path.join(home, '.claude/skills/late'), { recursive: true });
    fs.writeFileSync(path.join(home, '.claude/skills/late/SKILL.md'), '---\nname: late\ndescription: LATE-SKILL-DESC\n---\nbody\n');
    const think = await s.eff('claude.thinking');
    assert.deepEqual(think.on, [], JSON.stringify(think));
    assert.deepEqual(think.off.map((p) => p.text), ['- late: LATE-SKILL-DESC'], JSON.stringify(think));
    assert.ok(!fs.existsSync(path.join(dir, 'unit-effects.json')), '디스크에 남기지 않는다');
    // slcode 도구는 도구 설명 그대로 — 프롬프트 고정은 글이 없다
    const tools = await s.eff('slcode.tools');
    assert.equal(tools.now, true);
    assert.ok(tools.on.some((p) => p.where === 'tool:mcp__slcode__BackgroundRun') && tools.on.some((p) => p.where === 'tool:mcp__slcode__Subagent'), JSON.stringify(tools.on.map((p) => p.where)));
    await assert.rejects(s.eff('slcode.pin'), /no preview/);
    await assert.rejects(s.eff('nope'), /unknown item/);
    await assert.rejects(s.eff('__proto__'), /unknown item/);
  } finally {
    s.c.close();
    await s.h.close('test');
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  }
});

test('claude: 저장한 항목은 다시 띄울 때 실린다 — slcode 절을 빼고 도구를 막고, 고정한 글은 첫 턴 뒤에 받아 두었다가 직접 보내며(뺀 절 없이, git 상태를 붙여) 풀면 버린다', { timeout: 300000 }, async () => {
  const api = await sharedApi();
  const saved = { ...process.env };
  const home = tmp('home'), dir = tmp('state'), work = tmp('work');
  for (const k of Object.keys(process.env)) if (k.startsWith('CLAUDE') || k.startsWith('ANTHROPIC') || k.startsWith('GIT_')) delete process.env[k];
  Object.assign(process.env, { HOME: home, ANTHROPIC_API_KEY: 'sk-ant-api03-FAKEKEYFAKEKEY', ANTHROPIC_BASE_URL: api.url, SLCODE_GRACE_SECS: '1' });
  const git = (...a: string[]) => execFileSync('git', ['-C', work, ...a], { stdio: 'ignore' });
  git('init', '-q', '-b', 'main'); git('-c', 'user.name=tester', '-c', 'user.email=t@x', 'commit', '-q', '--allow-empty', '-m', 'first-commit-subject');
  const { runCore } = await import('../src/core.ts');
  const { connectSession } = await import('../src/client.ts');
  const { EventLog } = await import('../src/eventLog.ts');
  // 벤더 글을 고정하는 동작은 사용자 프로필에서 확인한다.
  await (await import('../src/profiles.ts')).addProfile('pinned', 'default', dir, ['claude.tool:Write=on']);
  const open = async (resume?: string) => {
    const h = await runCore({ dir, cwd: work, permissionMode: 'bypassPermissions', ...(resume ? { resume } : { profile: 'pinned' }) });
    const c = await connectSession(h.sock);
    await c.request('core.own', { pid: process.pid });
    await c.request('session.attach', { id: h.session.id });
    const turn = async (text: string) => {
      const end = new Promise<void>((r) => c.onEvent((m: any) => { if (m.event === 'session.event' && m.params.ev.kind === 'turn.end') r(); }));
      await c.request('session.send', { id: h.session.id, text });
      await end;
      return api.reqs.at(-1)!;
    };
    return { h, c, id: h.session.id, turn, call: (m: string, p: object = {}) => c.request(m, { id: h.session.id, ...p }) as Promise<any> };
  };
  const pinFile = (id: string) => path.join(EventLog.open(path.join(dir, 'sessions'), id)!.dir, 'pinned-prompt.json');
  const until = async (ok: () => boolean, what: string) => { for (const end = Date.now() + 120000; !ok(); await new Promise((r) => setTimeout(r, 200))) if (Date.now() > end) throw new Error(`timed out: ${what}`); };
  let s = await open();
  try {
    const first = await s.turn('one');
    assert.ok(first.system.join('\n').includes('# slcode display'));
    assert.ok(first.tools.includes('Write'));
    // 첫 턴 뒤에 받아 둔다 — 원문의 작업 폴더는 자리표시로
    await until(() => fs.existsSync(pinFile(s.id)), 'pinned-prompt.json');
    const pin = JSON.parse(fs.readFileSync(pinFile(s.id), 'utf8')) as { blocks: string[] };
    assert.ok(!JSON.stringify(pin).includes(work), '작업 폴더는 자리표시로');
    const head = pin.blocks.join('\n').split('\n').find((l) => /^# \S/.test(l) && !/environment/i.test(l))!.slice(2);
    // 저장만(later) — 이 실행은 그대로, 적용 대기로 보인다
    assert.deepEqual(await s.call('session.setConfig', { units: { 'slcode.display': false, 'claude.tool:Write': false, [`claude.sys:${head}`]: false }, later: true }), { ok: true, replace: false });
    const u = await s.call('session.units');
    assert.deepEqual([u.units['slcode.display'], u.saved], [true, { 'slcode.display': false, 'claude.tool:Write': false, [`claude.sys:${head}`]: false }]);
    const id = s.id;
    s.c.close(); await s.h.close('test');
    // 다시 띄우면 실린다 — 고정한 글을 직접 보내 그 절이 빠지고, Claude Code 가 빼는 git 상태를 slcode 가 붙인다
    s = await open(id);
    const next = await s.turn('two'), all = next.system.join('\n');
    assert.ok(!all.includes('# slcode display'), 'slcode 절을 뺐다');
    assert.ok(!next.tools.includes('Write'), '도구를 막았다');
    assert.ok(!all.includes(`# ${head}\n`), `고정한 글에서 ${head} 절을 뺐다`);
    assert.match(all, /gitStatus: This is the git status[\s\S]*Current branch: main[\s\S]*first-commit-subject/);
    assert.equal(all.split('gitStatus:').length, 2, 'git 상태는 한 번만');
    assert.ok(!/<(memory|config|cwd|home)>/.test(all), '자리표시가 남지 않는다');
    assert.deepEqual((await s.call('session.units')).saved, {});
    // 뺀 절을 다시 켜면 돌아온다
    assert.deepEqual(await s.call('session.setConfig', { units: { [`claude.sys:${head}`]: null }, later: true }), { ok: true, replace: false });
    s.c.close(); await s.h.close('test');
    s = await open(id);
    assert.ok((await s.turn('three')).system.join('\n').includes(`# ${head}\n`));
  } finally {
    s.c.close();
    await s.h.close('test');
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  }
});

for (const profile of ['default', 'bare']) test(`claude: ${profile}의 첫 요청에 실린 지시와 도구`, { timeout: 240000 }, async () => {
  const api = await sharedApi();
  const saved = { ...process.env };
  const home = tmp('home'), dir = tmp('state'), work = tmp('work');
  for (const k of Object.keys(process.env)) if (k.startsWith('CLAUDE') || k.startsWith('ANTHROPIC')) delete process.env[k];
  Object.assign(process.env, { HOME: home, ANTHROPIC_API_KEY: 'sk-ant-api03-FAKEKEYFAKEKEY', ANTHROPIC_BASE_URL: api.url, SLCODE_GRACE_SECS: '1' });
  const { runCore } = await import('../src/core.ts');
  const { connectSession } = await import('../src/client.ts');
  const h = await runCore({ dir, cwd: work, permissionMode: 'bypassPermissions', profile });
  const c = await connectSession(h.sock);
  try {
    await c.request('core.own', { pid: process.pid });
    await c.request('session.attach', { id: h.session.id });
    const { units } = await c.request('session.units', { id: h.session.id }) as { units: Record<string, boolean> };
    if (profile === 'bare') assert.deepEqual([units['slcode.display'], units['slcode.team'], units['slcode.tools'], units['slcode.pin'], units['claude.memory'], units['claude.agent']], [false, false, false, false, true, true]);
    const end = new Promise<void>((r) => c.onEvent((m: any) => { if (m.event === 'session.event' && m.params.ev.kind === 'turn.end') r(); }));
    await c.request('session.send', { id: h.session.id, text: 'one' });
    await end;
    const req = api.reqs.at(-1)!, all = req.system.join('\n');
    const { DEFAULT_BASE_PROMPT, DEFAULT_SLCODE_PROMPT } = await import('../src/prompt.ts');
    if (profile === 'default') {
      assert.ok(all.includes(DEFAULT_BASE_PROMPT) && all.includes(DEFAULT_SLCODE_PROMPT));
      assert.match(all, /# slcode subagents and teammates\nFor slcode sessions/);
      // 지연 로드되는 웹 도구는 첫 요청에서 DeferredToolPlaceholder로 보인다. SDK의 전체 목록과 함께 확인한다.
      const catalog = await c.request('session.catalog', { id: h.session.id }) as { ready: { tools: string[] } };
      const tools = new Set([...req.tools, ...catalog.ready.tools]);
      for (const t of ['Edit', 'Write', 'NotebookEdit', 'ScheduleWakeup']) assert.ok(!tools.has(t), t);
      for (const t of ['Bash', 'Read', 'WebSearch', 'WebFetch', 'mcp__slcode__BackgroundRun', 'mcp__slcode__BackgroundStop', 'mcp__slcode__FlowTool', 'mcp__slcode__FlowNext']) assert.ok(tools.has(t), t);
      const disp = await c.request('session.unitEffect', { id: h.session.id, unit: 'slcode.display' }) as { on: { text: string }[] };
      assert.equal(disp.on[0].text, slcodeSection('slcode display', DEFAULT_SLCODE_PROMPT));
      return;
    }
    assert.ok(!all.includes(DEFAULT_BASE_PROMPT));
    assert.ok(!/# slcode /.test(all), 'slcode 절이 없다');
    assert.ok(!req.tools.some((t) => t.startsWith('mcp__slcode__')), JSON.stringify(req.tools));
    assert.ok(req.tools.includes('Agent') && req.tools.includes('Workflow'), 'Claude Code 도구는 그대로');
    assert.match(all, /# (auto )?memory/i, 'auto memory 를 끄지 않았다 — 설정이 없으면 Claude 기본(켬)');
  } finally {
    c.close();
    await h.close('test');
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  }
});
