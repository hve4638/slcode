// ACP 어댑터(antigravity) — 가짜 agy(test/fixtures/fake-agy.mjs)로 매핑을 본다. 실제 agy 는 부르지 않는다 (ticket slcode-antigravity-vendor)
import { startupDefaults } from '../src/startupDefaults.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { serveSession } from '../src/serve.ts';
import { connectSession } from '../src/client.ts';
import { EventLog } from '../src/eventLog.ts';
import { corePaths } from '../src/paths.ts';
import { acpTool, acpToolResult, agyUsageLimits } from '../src/acp.ts';
import { vendorResumeCommand } from '../src/vendor.ts';
import { SLCODE_PROMPT } from '../src/prompt.ts';

const FAKE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'fake-agy.mjs');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const deadline = (ms: number, msg: string) => new Promise<never>((_, j) => setTimeout(() => j(new Error(msg)), ms).unref());
const lines = (file: string) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
async function until<T>(get: () => T | undefined | null | false, msg: string, ms = 20000): Promise<T> {
  for (const t0 = Date.now(); Date.now() - t0 < ms; await sleep(50)) { const v = get(); if (v) return v; }
  throw new Error(msg);
}

function setup() {
  process.env.SLCODE_GRACE_SECS = '1';
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'slcode-acp-'));
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'slcode-work-'));
  const agyLog = path.join(dir, 'agy.jsonl');
  process.env.SLCODE_AGY_BIN = `${process.execPath} ${FAKE} --log=${agyLog}`;
  return { dir, work, agyLog };
}

/** 한 턴 — 승인 요청이 오면 answer 로 답한다. 그 턴의 이벤트들 */
async function turn(c: any, id: string, text: string, answer?: (ev: any) => unknown) {
  const evs: any[] = [];
  let ended = false;
  const done = new Promise<void>((r) => c.onEvent((m: any) => {
    if (m.event !== 'session.event' || ended) return;
    const ev = m.params.ev; evs.push(ev);
    if (ev.kind === 'approval.requested' && answer) void c.request('session.approve', { id, requestId: ev.requestId, ...(answer(ev) as object) });
    if (ev.kind === 'turn.end') { ended = true; r(); }
  }));
  await c.request('session.send', { id, text });
  await Promise.race([done, deadline(15000, `turn ${text} timeout`)]);
  return evs;
}

test('acp: 도구 이름·결과, usage 한도 읽기, export 명령 (단위)', () => {
  assert.deepEqual(acpTool({ name: 'run_command', kind: 'execute', title: 'echo hi', rawInput: { CommandLine: 'echo hi' } }), { name: 'Bash', input: { CommandLine: 'echo hi', command: 'echo hi' } });
  assert.equal(acpTool({ name: 'mcp_slcode_Subagent', kind: 'other', rawInput: { prompt: 'x' } }).name, 'mcp:slcode/Subagent');
  // agy 1.5.28 — MCP 호출은 call_mcp_tool·kind execute 에 ServerName·ToolName·Arguments (2026-12-11 실측, ticket slcode-dual-chat-reader)
  assert.deepEqual(acpTool({ name: 'call_mcp_tool', kind: 'execute', title: 'MCP Tool ReadPair', rawInput: { ServerName: 'slcode', ToolName: 'ReadPair', Arguments: { from: 2 } } }), { name: 'mcp:slcode/ReadPair', input: { from: 2 } });
  assert.equal(acpTool({ name: 'view_file', kind: 'read', rawInput: { AbsolutePath: '/a/b.ts' } }).input.file_path, '/a/b.ts');
  assert.deepEqual(acpToolResult({ status: 'completed', rawOutput: { output: 'Created At: x\nCompleted At: y\nCommand exited with code 0.\n\nCommand output:\nhi\r\n', exit_code: 0 } }), { ok: true, summary: 'Command exited with code 0.\n\nCommand output:\nhi' });
  assert.equal(acpToolResult({ status: 'completed', rawOutput: { output: 'x', exit_code: 2 } }).ok, false);
  assert.deepEqual(acpToolResult({ status: 'completed' }), { ok: true, summary: '' }, 'MCP 도구는 결과가 오지 않는다');
  const usage = { command: { data: { groups: [
    { description: 'Models within this group: Gemini 3.8 Flash', buckets: [{ window: 'weekly', remaining_fraction: 0.75, reset_time: '2026-12-04T09:37:26Z' }, { window: '5h', remaining_fraction: 0.9, reset_time: '2026-11-29T09:08:06Z' }] },
    { description: 'Models within this group: Claude Opus 5.5', buckets: [{ window: 'weekly', remaining_fraction: 1, reset_time: '1970-01-01T00:00:00Z' }] }] } } };
  assert.deepEqual(agyUsageLimits(usage, 'Gemini 3.8 Flash'), { fiveHour: { pct: 10, resetsAt: '2026-11-29T09:08:06Z' }, sevenDay: { pct: 25, resetsAt: '2026-12-04T09:37:26Z' }, scoped: [] });
  assert.deepEqual(agyUsageLimits(usage, 'Claude Opus 5.5'), { fiveHour: null, sevenDay: { pct: 0, resetsAt: null }, scoped: [] }, '쓴 적 없는 창은 1970 — 초기화 시각 없음');
  assert.equal(agyUsageLimits({}, null), null);
  assert.equal(vendorResumeCommand('antigravity', '/w', 'conv-1'), "cd '/w' && agy --conversation conv-1");
});

test('acp: initialize→session/new(지시·slcode MCP), 도구·승인·turn.end, 모델·effort·모드, 한도, 질문, 자동 허락, 중단, resume', async () => {
  const { dir, work, agyLog } = setup();
  const h = await serveSession({ dir, cwd: work, vendor: 'antigravity', web: false, permissionMode: 'default' });
  assert.equal(h.session.vendor, 'antigravity');
  const id = h.session.id;
  const c = await connectSession(h.sock);
  try {
    await c.request('session.attach', { id });
    const log = await until(() => { const l = EventLog.open(corePaths(dir).sessionsDir, id)!; return l.all.some((x) => x.ev.kind === 'session.ready') && l; }, 'not ready');
    const ready = log.all.find((x) => x.ev.kind === 'session.ready')!.ev as any;
    assert.equal(ready.vendor, 'antigravity'); assert.equal(ready.model, 'fake-flash'); assert.equal(ready.vendorSessionId, 'conv-1'); assert.equal(ready.version, '9.9.9');
    assert.equal(log.meta.vendorSessionId, 'conv-1', '대화 id 는 session/new 뒤 바로 (agy 는 그때 대화를 만든다)');
    const calls = lines(agyLog);
    const init = calls.find((x) => x.method === 'initialize').params;
    assert.equal(init.clientInfo.name, 'slcode'); assert.deepEqual(init.clientCapabilities, { fs: { readTextFile: false, writeTextFile: false }, terminal: false });
    assert.ok(!calls.some((x) => x.method === 'authenticate'), '로그인 흐름을 열지 않는다');
    const nw = calls.find((x) => x.method === 'session/new').params;
    assert.ok(nw._meta.antigravity.systemPrompt.append.startsWith(SLCODE_PROMPT), 'slcode 고정 지시는 systemPrompt.append');
    assert.equal(nw.mcpServers[0].name, 'slcode');
    assert.ok(nw.mcpServers[0].env.some((e: any) => e.name === 'SLCODE_SESSION_ID' && e.value === id));
    const mcp = await until(() => lines(agyLog).find((x) => x.mcp === 'slcode'), 'mcpMain tools/list');
    assert.deepEqual(mcp.tools, ['Subagent', 'ContinueSubagent', 'BackgroundRun', 'BackgroundStop', 'FlowEnter', 'FlowNext', 'FlowTool', 'FlowLeave', 'FlowStatus', 'ReadPair']); assert.equal(mcp.schema, 'object');

    // 승인 요청 모드 — 명령 승인 카드, 허락하면 결과 줄(앞의 Created At 줄을 뗀다)
    let evs = await turn(c, id, 'hello', () => ({ decision: 'allow' }));
    const ts = evs.find((e) => e.kind === 'tool.start'); assert.equal(ts.name, 'Bash'); assert.equal(ts.input.command, 'echo hi'); assert.equal(ts.toolUseId, 'call_1');
    const ap = evs.find((e) => e.kind === 'approval.requested'); assert.equal(ap.name, 'Bash'); assert.equal(ap.toolUseId, 'call_1');
    const te = evs.find((e) => e.kind === 'tool.end'); assert.equal(te.ok, true); assert.match(te.summary, /^Command exited with code 0\./);
    assert.ok(evs.some((e) => e.kind === 'thinking.delta' && e.text === 'thinking'));
    assert.equal(evs.filter((e) => e.kind === 'text.delta').map((e) => e.text).join(''), 'echo:hello decision=allow');
    const end = evs.find((e) => e.kind === 'turn.end');
    assert.equal(end.ok, true); assert.equal(end.costUsd, null); assert.deepEqual(end.usage, { input: 100, output: 7, cacheRead: 30, cacheWrite: 0 });

    // 거절
    evs = await turn(c, id, 'again', () => ({ decision: 'deny' }));
    assert.equal(evs.find((e) => e.kind === 'tool.end').ok, false); assert.ok(evs.some((e) => e.kind === 'text.delta' && /decision=deny/.test(e.text)));

    // 모델·effort — configOptions 그대로, efforts 는 지금 모델만
    const models = await c.request('session.models', { id });
    assert.equal(models.current, 'fake-flash');
    assert.deepEqual(models.models.map((m: any) => [m.value, m.displayName, m.efforts ?? null]), [['fake-flash', 'Fake Flash', ['low', 'medium', 'high']], ['fake-pro', 'Fake Pro', null], ['fake-claude', 'Fake Claude', null]]);
    await c.request('session.setModel', { id, model: 'fake-pro' });
    await c.request('session.setEffort', { id, effort: 'low' });
    const m2 = await c.request('session.models', { id });
    assert.equal(m2.current, 'fake-pro'); assert.equal(m2.effort, 'low');
    assert.deepEqual(lines(agyLog).filter((x) => x.method === 'session/set_config_option').map((x) => [x.params.configId, x.params.value]), [['model', 'fake-pro'], ['thought_level', 'low']]);

    // 상태 — 컨텍스트는 usage_update, 한도는 뒤에서 /usage 를 읽어 사본으로 (처음은 비어 있다)
    const st = await c.request('session.status', { id });
    assert.deepEqual(st.context, { tokens: 2000, max: 1048576, pct: (2000 / 1048576) * 100 });
    let limits: any = null;
    for (const t0 = Date.now(); !limits && Date.now() - t0 < 10000; await sleep(100)) limits = (await c.request('session.status', { id })).limits;
    assert.deepEqual(limits, { fiveHour: { pct: 10, resetsAt: '2026-11-29T09:08:06Z' }, sevenDay: { pct: 25, resetsAt: '2026-12-04T09:37:26Z' }, scoped: [] });
    assert.deepEqual((await c.request('session.commands', { id })).map((x: any) => x.name), ['goal', 'compact']);

    // 세션 구성의 system prompt — 격리한 agy 를 공식 게이트웨이 설정으로 가짜 게이트웨이에 한 번 돌려 본 요청을 받는다 (사용자 2026-11-29 B안)
    const pv = await c.request('session.promptPreview', { id });
    assert.deepEqual(pv.blocks.map((b: any) => b.source), ['vendor', 'slcode', 'team']);
    assert.equal(pv.blocks[0].text, 'FAKE AGY BASE PROMPT'); assert.equal(pv.blocks[1].text, SLCODE_PROMPT.trim());
    assert.deepEqual(pv.context, ['<USER_REQUEST>\nx\n</USER_REQUEST>']);
    assert.ok(pv.blocks[2].text.includes('(mcp_slcode_Subagent)'), '팀 지시는 agy 가 보는 도구 이름으로');
    const gws = lines(agyLog).filter((x) => x.gateway).map((x) => x.gateway);
    assert.equal(gws.length, 1);
    assert.ok(gws[0].home.includes('slcode-acp-capture-') && !fs.existsSync(gws[0].home), '격리 HOME 에서 돌고 끝나면 지운다');
    assert.ok(gws[0].args.includes('--gemini-dir') && gws[0].args.includes('--disable-telemetry')); assert.equal(gws[0].model, 'fake-pro'); assert.equal(gws[0].key, true);
    await c.request('session.promptPreview', { id });
    assert.equal(lines(agyLog).filter((x) => x.gateway).length, 1, '같은 모델이면 다시 돌리지 않는다');

    // 질문(interaction_) — 질문 카드로, 고른 label 의 optionId 로 답한다
    evs = await turn(c, id, 'ask', (ev) => ({ decision: 'allow', updatedInput: { answers: { [ev.input.questions[0].question]: 'Blue' } } }));
    const q = evs.find((e) => e.kind === 'approval.requested');
    assert.equal(q.name, 'AskUserQuestion'); assert.deepEqual(q.input.questions[0].options.map((o: any) => o.label), ['Red', 'Blue']);
    assert.ok(evs.some((e) => e.kind === 'text.delta' && e.text === 'picked=b'));

    // 묻지 않는 slcode 도구(FlowNext)는 승인 요청 모드에서도 slcode 가 허락한다
    evs = await turn(c, id, 'slcodetool');
    assert.ok(!evs.some((e) => e.kind === 'approval.requested')); assert.ok(evs.some((e) => e.kind === 'text.delta' && e.text === 'decision=allow'));
    assert.equal(evs.find((e) => e.kind === 'tool.start').name, 'mcp:slcode/FlowNext');
    assert.equal(evs.find((e) => e.kind === 'tool.end').summary, 'flow moved', 'MCP 결과 글이 온다 (1.5.28)');

    // 자동 승인 = agy 자체 auto 모드, 전체 액세스 = default + slcode 가 모두 허락
    await c.request('session.setMode', { id, mode: 'auto' });
    evs = await turn(c, id, 'm1');
    assert.ok(evs.some((e) => e.kind === 'text.delta' && /decision=auto/.test(e.text)));
    await c.request('session.setMode', { id, mode: 'bypassPermissions' });
    evs = await turn(c, id, 'm2');
    assert.ok(!evs.some((e) => e.kind === 'approval.requested')); assert.ok(evs.some((e) => e.kind === 'text.delta' && /decision=allow/.test(e.text)));
    assert.deepEqual(lines(agyLog).filter((x) => x.method === 'session/set_mode').map((x) => x.params.modeId), ['auto', 'default']);

    // 중단 — 턴이 도는 동안에만 session/cancel
    const cancelsBefore = lines(agyLog).filter((x) => x.method === 'session/cancel').length;
    await c.request('session.interrupt', { id });
    assert.equal(lines(agyLog).filter((x) => x.method === 'session/cancel').length, cancelsBefore, 'idle 에서는 보내지 않는다');
    const slow = turn(c, id, 'slow');
    await until(() => lines(agyLog).some((x) => x.method === 'session/prompt' && x.params.prompt[0].text === 'slow'), 'slow prompt');
    await c.request('session.interrupt', { id });
    evs = await slow;
    assert.equal(evs.find((e) => e.kind === 'turn.end').interrupted, true);

    // 로그인 필요 — turn.end errorKind auth
    evs = await turn(c, id, 'auth');
    const ae = evs.find((e) => e.kind === 'turn.end'); assert.equal(ae.ok, false); assert.equal(ae.errorKind, 'auth'); assert.match(ae.error, /로그인/);

    await assert.rejects(c.request('session.rewind', { id, seq: 1 }), /not supported/);
    await assert.rejects(c.request('session.setInspect', { id, on: true }), /not supported/);
    await assert.rejects(c.request('session.systemPrompt', { id }), /Claude sessions/);
  } finally { c.close(); await h.close('test'); }

  // resume — 같은 대화 id 로 session/resume, 모델·effort 는 meta 에서 다시 건다
  fs.writeFileSync(agyLog, '');
  const h2 = await serveSession({ dir, cwd: work, resume: id, web: false });
  try {
    await until(() => EventLog.open(corePaths(dir).sessionsDir, id)!.all.filter((x) => x.ev.kind === 'session.ready').length >= 2, 'resume ready');
    const calls = lines(agyLog);
    assert.equal(calls.find((x) => x.method === 'session/resume').params.sessionId, 'conv-1');
    assert.ok(!calls.some((x) => x.method === 'session/new'));
    assert.deepEqual(calls.filter((x) => x.method === 'session/set_config_option').map((x) => [x.params.configId, x.params.value]), [['model', 'fake-pro'], ['thought_level', 'low']]);
  } finally { await h2.close('test'); }

  // 대화가 없어졌으면 새 대화로 — 지난 턴이 있던 세션이라 알린다
  const l = EventLog.open(corePaths(dir).sessionsDir, id)!; l.updateMeta({ vendorSessionId: 'gone' }); l.close();
  const h3 = await serveSession({ dir, cwd: work, resume: id, web: false });
  try {
    const log = await until(() => { const x = EventLog.open(corePaths(dir).sessionsDir, id)!; return x.all.filter((e) => e.ev.kind === 'session.ready').length >= 3 && x; }, 'fallback ready');
    assert.equal(log.meta.vendorSessionId, 'conv-1');
    assert.ok(log.all.some((e) => e.ev.kind === 'error' && /이어 가지 못해 새 대화로/.test((e.ev as any).message)));
  } finally { await h3.close('test'); }
});

test('acp: agy가 자동 승인을 거절하면 승인 요청으로 동작하고 표시도 일치한다', async () => {
  const { dir, work } = setup();
  const h = await serveSession({ dir, cwd: work, vendor: 'antigravity', web: false, env: { FAKE_AGY_NO_AUTO: '1' } });
  const id = h.session.id, c = await connectSession(h.sock);
  try {
    await c.request('session.models', { id });
    const { info, history } = await c.request('session.attach', { id });
    const evs = await turn(c, id, 'approval', () => ({ decision: 'deny' }));
    assert.ok(evs.some((e) => e.kind === 'approval.requested'));
    assert.equal(info.permissionMode, 'default');
    assert.ok(history.some(({ ev }) => ev.kind === 'session.ready' && ev.permissionMode === 'default'));
    await c.request('session.setMode', { id, mode: 'auto', remember: true });
    assert.deepEqual(startupDefaults(dir, 'main'), {}, '거절된 자동 승인은 저장하지 않는다');
  } finally { c.close(); await h.close('test'); }
});

test('acp: 명령 목록이 session/new 뒤에 늦게 오면 기다려 주고, 끝내 오지 않으면 제한 시간 뒤 빈 목록 (ticket agy-commands-late)', async () => {
  for (const [cmds, want] of [['300', ['goal', 'compact']], ['none', []]] as const) {
    const { dir, work } = setup();
    process.env.FAKE_AGY_CMDS = cmds;
    const h = await serveSession({ dir, cwd: work, vendor: 'antigravity', web: false, permissionMode: 'default' });
    const c = await connectSession(h.sock);
    try {
      await c.request('session.attach', { id: h.session.id });
      const t0 = Date.now();
      assert.deepEqual((await c.request('session.commands', { id: h.session.id })).map((x: any) => x.name), want, `FAKE_AGY_CMDS=${cmds}`);
      if (cmds === 'none') assert.ok(Date.now() - t0 < 10000, '오지 않아도 제한 시간 뒤 답한다');
    } finally { delete process.env.FAKE_AGY_CMDS; c.close(); await h.close('test'); }
  }
});

test('acp: 설치되지 않은 agy 로는 벤더를 바꾸지 않는다, antigravity 세션은 fork·세션 파일을 거절', async () => {
  const { dir, work } = setup();
  process.env.SLCODE_AGY_BIN = path.join(dir, 'no-such-agy');
  const h = await serveSession({ dir, cwd: work, web: false });
  const c = await connectSession(h.sock);
  try {
    await c.request('session.attach', { id: h.session.id });
    await assert.rejects(c.request('session.setVendor', { id: h.session.id, vendor: 'antigravity' }), /agy is not available/);
    assert.equal(EventLog.open(corePaths(dir).sessionsDir, h.session.id)!.meta.vendor, 'claude');
  } finally { c.close(); await h.close('test'); }
  const { forkSession } = await import('../src/fork.ts');
  const { exportBundle } = await import('../src/bundle.ts');
  const log = EventLog.create(corePaths(dir).sessionsDir, { id: 'aaaa0001', vendor: 'antigravity', cwd: work, title: null, vendorSessionId: 'conv-9', createdAt: 1, permissionMode: 'auto', raw: false });
  await assert.rejects(forkSession(corePaths(dir).sessionsDir, 'aaaa0001'), /not supported for antigravity/);
  assert.throws(() => exportBundle(log, dir, path.join(dir, 'x.slcode')), /not supported for antigravity/);
  log.close();
});
