// 가짜 codex app-server — stdio JSON 줄 프로토콜의 최소 흉내 (테스트용, API 호출 없음).
// initialize·thread/start·thread/resume·thread/fork(새 id fork-<원본>)·thread/read(turns 는 FAKE_CODEX_TURNS 파일, 없으면 빈 배열)·model/list·turn/start·turn/interrupt·thread/compact/start 에 답하고,
// turn/start 뒤 델타 → 명령 승인 요청 → 완료 알림을 낸다.
// FAKE_CODEX_CALLS 면 thread/* 요청의 메서드·developerInstructions(·thread/fork 의 lastTurnId) 와 skills/extraRoots/set 의 extraRoots 를 그 파일에 한 줄씩 남긴다.
// 본문이 auth-fail 이면 인증 실패 턴을 흉내 낸다. FAKE_CODEX_IGNORE_INTERRUPT 면 turn/interrupt 에 답하지 않는다 (느린 종료 — slcode 는 2초 기다린다)
// inspect (ticket slcode-inspect-codex): config/read 는 -c openai_base_url 을 sessionFlags 층, FAKE_CODEX_USER_BASE 를 user 층으로 답한다.
// 본문이 ws 면 -c 로 받은 주소(없으면 FAKE_CODEX_USER_BASE)의 /responses 에 WebSocket 으로 response.create 둘(둘째는 previous_response_id 로 증분)을 보내고 끝난 뒤 턴을 마친다.
// no-call 이면 API 를 부르지 않고 성공한 턴으로 마친다. tools 면 명령 성공·실패, 파일 변경, MCP 도구 항목을 내고 마친다
// FAKE_CODEX_LOST 면 thread/resume 이 rollout 없음으로 실패한다 (턴 없는 thread·지워진 기록, ticket slcode-resume-empty-claude)
// FAKE_CODEX_ENV 면 기동 때 받은 PATH·SLCODE_SESSION_ID·CORE_X·인자를 그 파일에 JSON 으로 남긴다 (ticket slcode-session-bin-path, 에이전트 플러그인 env·MCP 인자는 slcode-agent-plugin-codex). SE_* 는 se 에 모은다 (세션 env, ticket slcode-new-session-env), SLCODE_PARAM_* 는 sp 에 (세션 인자, ticket slcode-agent-plugin-part-when) SLCODE_PROVIDER_KEY 도 (custom provider, ticket slcode-custom-provider)
// FAKE_CODEX_FLOW_CMD 면 flow 팀원 노드의 첫 지시(You work on node [...])·flow 진입 표시로 시작하는 첫 메시지(team new --flow)나 'take an exit' 이 든 턴 안에서 그 bash 명령을 돌리고 출력을 답으로 마친다 (flow.test.ts, ticket slcode-flow-team-node)
import fs from 'node:fs';
import { execFile } from 'node:child_process';
import readline from 'node:readline';
import WebSocket from 'ws';
// 다 쓴 뒤 이름을 바꾼다 — 파일이 보이자마자 읽는 테스트가 빈 파일을 JSON 으로 읽다 실패했다 (ticket slcode-tests-flaky-under-load)
if (process.env.FAKE_CODEX_ENV) { fs.writeFileSync(`${process.env.FAKE_CODEX_ENV}.${process.pid}`, JSON.stringify({ PATH: process.env.PATH, SLCODE_SESSION_ID: process.env.SLCODE_SESSION_ID, CORE_X: process.env.CORE_X, SLCODE_PROVIDER_KEY: process.env.SLCODE_PROVIDER_KEY, se: Object.fromEntries(Object.entries(process.env).filter(([k]) => k.startsWith('SE_'))), sp: Object.fromEntries(Object.entries(process.env).filter(([k]) => k.startsWith('SLCODE_PARAM_'))), args: process.argv.slice(2) })); fs.renameSync(`${process.env.FAKE_CODEX_ENV}.${process.pid}`, process.env.FAKE_CODEX_ENV); }
// FAKE_CODEX_TERM_WAIT 면 SIGTERM·stdin 닫힘을 받아도 그 파일에 적힌 pid 가 없어질 때까지 내려가지 않는다 — core 교체 중 벤더를 내리는 사이에 일을 끼운다 (ticket slcode-flaky-tests)
let termWait = null;
const holdExit = () => { termWait ??= setInterval(() => { try { process.kill(Number(fs.readFileSync(process.env.FAKE_CODEX_TERM_WAIT, 'utf8')), 0); } catch { process.exit(0); } }, 20); };
if (process.env.FAKE_CODEX_TERM_WAIT) { process.on('SIGTERM', holdExit); process.stdin.on('end', holdExit); }
const argBase = process.argv.join(' ').match(/openai_base_url="([^"]+)"/)?.[1] ?? null;
/** 요청 하나 — response.completed 까지 받은 이벤트의 response id */
const call = (ws, msg) => new Promise((resolve, reject) => {
  const on = (data) => { const ev = JSON.parse(String(data)); if (ev.type === 'response.completed' || ev.type === 'response.failed') { ws.off('message', on); resolve(ev.response?.id); } };
  ws.on('message', on); ws.once('error', reject);
  ws.send(JSON.stringify(msg));
});
async function wsTurn(text) {
  const base = argBase ?? process.env.FAKE_CODEX_USER_BASE;
  if (!base || text === 'no-call') return;
  const ws = new WebSocket(`${base.replace(/^http/, 'ws')}/responses`, { headers: { authorization: 'Bearer FAKETOKEN', 'chatgpt-account-id': 'acct-1' } });
  await new Promise((r, j) => { ws.once('open', r); ws.once('error', j); });
  const first = [{ type: 'message', role: 'user', content: [{ type: 'input_text', text }] }];
  const id = await call(ws, { type: 'response.create', model: 'fake-model', instructions: 'be brief', input: first, tools: [{ type: 'function', name: 'shell' }], stream: true, store: false });
  await call(ws, { type: 'response.create', model: 'fake-model', instructions: 'be brief', previous_response_id: id, input: [{ type: 'function_call_output', call_id: 'c1', output: 'ok' }], tools: [{ type: 'function', name: 'shell' }], stream: true, store: false });
  ws.close();
}
const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');
const notify = (method, params) => out({ jsonrpc: '2.0', method, params });
let reqId = 100; const thread = { id: 'thr-1', cwd: process.cwd() };
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  let m; try { m = JSON.parse(line); } catch { return; }
  if (m.id !== undefined && m.method === undefined) { // 우리 서버 요청에 대한 응답 (승인)
    if (m.id === 100) { notify('item/completed', { threadId: thread.id, turnId: 't-1', item: { type: 'commandExecution', id: 'exec-1', command: 'touch x', cwd: thread.cwd, status: m.result?.decision === 'accept' || m.result?.decision === 'acceptForSession' ? 'completed' : 'declined', exitCode: 0, aggregatedOutput: 'ok' } });
      notify('item/agentMessage/delta', { threadId: thread.id, turnId: 't-1', itemId: 'msg-2', delta: `decision=${m.result?.decision}` });
      notify('thread/tokenUsage/updated', { threadId: thread.id, turnId: 't-1', tokenUsage: { total: { totalTokens: 1000, inputTokens: 900, cachedInputTokens: 100, cacheWriteInputTokens: 0, outputTokens: 100, reasoningOutputTokens: 0 }, last: { totalTokens: 500, inputTokens: 450, cachedInputTokens: 50, cacheWriteInputTokens: 0, outputTokens: 50, reasoningOutputTokens: 0 }, modelContextWindow: 200000 } });
      notify('turn/completed', { threadId: thread.id, turn: { id: 't-1', status: 'completed', error: null, durationMs: 12, items: [] } }); }
    return;
  }
  const reply = (result) => out({ jsonrpc: '2.0', id: m.id, result });
  if (process.env.FAKE_CODEX_CALLS && m.method?.startsWith('thread/')) fs.appendFileSync(process.env.FAKE_CODEX_CALLS, JSON.stringify({ method: m.method, config: m.params?.config, baseInstructions: m.params?.baseInstructions, developerInstructions: m.params?.developerInstructions ?? null, ...(m.params?.items ? { items: m.params.items } : {}), ...(m.params?.lastTurnId ? { lastTurnId: m.params.lastTurnId } : {}) }) + '\n');
  if (process.env.FAKE_CODEX_CALLS && m.method === 'skills/extraRoots/set') fs.appendFileSync(process.env.FAKE_CODEX_CALLS, JSON.stringify({ method: m.method, extraRoots: m.params.extraRoots }) + '\n');
  switch (m.method) {
    case 'initialize': return reply({ userAgent: 'fake/0.0.1 (test)', codexHome: '/tmp', platformFamily: 'unix', platformOs: 'linux' });
    case 'initialized': return;
    case 'skills/extraRoots/set': return reply({});
    case 'skills/list': {
      const skills = process.env.FAKE_CODEX_SKILLS ? JSON.parse(fs.readFileSync(process.env.FAKE_CODEX_SKILLS, 'utf8')) : [];
      return reply({ data: m.params.cwds.map((cwd) => ({ cwd, skills, errors: [] })) });
    }
    case 'thread/inject_items': return reply({});
    case 'config/read': return reply({ config: {}, origins: {}, layers: [...(argBase ? [{ name: { type: 'sessionFlags' }, config: { openai_base_url: argBase } }] : []), { name: { type: 'user', file: '/tmp/config.toml' }, config: process.env.FAKE_CODEX_USER_BASE ? { openai_base_url: process.env.FAKE_CODEX_USER_BASE } : {} }] });
    case 'thread/resume': if (process.env.FAKE_CODEX_LOST) return out({ jsonrpc: '2.0', id: m.id, error: { code: -32600, message: `no rollout found for thread id ${m.params.threadId}` } }); // fallthrough
    case 'thread/start': return reply({ thread: { id: m.method === 'thread/resume' ? m.params.threadId : thread.id, turns: [] }, model: m.params.model ?? 'fake-model', modelProvider: 'fake', cwd: m.params.cwd, approvalPolicy: m.params.approvalPolicy, sandbox: {}, reasoningEffort: 'medium' });
    case 'thread/fork': return reply({ thread: { id: `fork-${m.params.threadId}`, turns: [] }, model: m.params.model ?? 'fake-model', modelProvider: 'fake', cwd: m.params.cwd, approvalPolicy: m.params.approvalPolicy, sandbox: {}, reasoningEffort: 'medium' });
    case 'thread/read': return reply({ thread: { id: m.params.threadId, turns: process.env.FAKE_CODEX_TURNS ? JSON.parse(fs.readFileSync(process.env.FAKE_CODEX_TURNS, 'utf8')) : [] } });
    case 'model/list': return reply({ data: [{ id: 'fake-model', model: 'fake-model', displayName: 'Fake 1.0', description: 'test', hidden: false, isDefault: true, supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'high' }], defaultReasoningEffort: 'medium' }], nextCursor: null });
    case 'account/rateLimits/read': return reply({ rateLimits: { primary: { usedPercent: 3, windowDurationMins: 300, resetsAt: 1800000000 }, secondary: { usedPercent: 40, windowDurationMins: 10080, resetsAt: 1800500000 } } });
    case 'thread/compact/start': {
      reply({});
      notify('turn/started', { threadId: thread.id, turn: { id: 't-c' } });
      notify('item/started', { threadId: thread.id, turnId: 't-c', item: { type: 'contextCompaction', id: 'c-1' } });
      notify('item/completed', { threadId: thread.id, turnId: 't-c', item: { type: 'contextCompaction', id: 'c-1' } });
      notify('turn/completed', { threadId: thread.id, turn: { id: 't-c', status: 'completed', items: [] } });
      break;
    }
    case 'turn/start': {
      if (process.env.FAKE_CODEX_ITEMS) fs.writeFileSync(process.env.FAKE_CODEX_ITEMS, JSON.stringify(m.params.input));
      reply({ turn: { id: 't-1', status: 'inProgress' } });
      const text = m.params.input.find((i) => i.type === 'text')?.text ?? '';
      if (process.env.FAKE_CODEX_NEAR_FULL) notify('thread/tokenUsage/updated', { threadId: thread.id, turnId: 't-1',
        tokenUsage: { last: { totalTokens: 185000, inputTokens: 184900, outputTokens: 100 }, modelContextWindow: 250000 } });
      if (process.env.FAKE_CODEX_INPUT) fs.appendFileSync(process.env.FAKE_CODEX_INPUT, JSON.stringify(text) + '\n');
      notify('turn/started', { threadId: thread.id, turn: { id: 't-1' } });
      if (text === 'auth-fail') { // 로그인 없는 codex 의 꼴 (codex-cli 0.159 실측 2026-10-15): 재시도 알림들 → 마지막 오류 → turn/completed failed
        const error = (message) => ({ message, codexErrorInfo: { httpConnectionFailed: { httpStatusCode: 401 } }, additionalDetails: null });
        for (const n of [1, 2]) notify('error', { threadId: thread.id, turnId: 't-1', willRetry: true, error: error(`Reconnecting... ${n}/5`) });
        notify('error', { threadId: thread.id, turnId: 't-1', willRetry: false, error: error('unexpected status 401 Unauthorized') });
        notify('turn/completed', { threadId: thread.id, turn: { id: 't-1', status: 'failed', error: error('unexpected status 401 Unauthorized'), durationMs: 5, items: [] } });
        return;
      }
      if (process.env.FAKE_CODEX_FLOW_CMD && /You work on node \[|take an exit|^<slcode-flow-enter:/.test(text)) {
        execFile('bash', ['-c', process.env.FAKE_CODEX_FLOW_CMD], (e, stdout, stderr) => {
          notify('item/agentMessage/delta', { threadId: thread.id, turnId: 't-1', itemId: 'msg-1', delta: `${stdout}${stderr}` });
          notify('turn/completed', { threadId: thread.id, turn: { id: 't-1', status: e ? 'failed' : 'completed', error: e ? { message: e.message } : null, durationMs: 1, items: [] } });
        });
        return;
      }
      // 자식 세션 시험 (children.test.ts) — 메시지 턴은 승인을 묻지 않고 끝낸다. 부모가 승인 대기에 서 있으면 다음 메시지가 턴이 되지 않는다
      if (process.env.FAKE_CODEX_MAIL_DONE && text.startsWith('<slcode-message')) {
        notify('item/agentMessage/delta', { threadId: thread.id, turnId: 't-1', itemId: 'msg-1', delta: 'read' });
        notify('turn/completed', { threadId: thread.id, turn: { id: 't-1', status: 'completed', error: null, durationMs: 1, items: [] } });
        return;
      }
      if (text === 'web-search') { // codex-cli 0.177.3 — 웹 작업은 완료 때 검색어·주소가 온다. 시작과 다른 순서로 끝낸다
        const items = [
          { query: '', action: { type: 'other' } }, // 완료에 입력이 없어도 시작 검색어를 유지한다
          { query: '한강 수위', action: { type: 'search', query: '한강 수위', queries: null } },
          { query: '서울 날씨…', action: { type: 'search', query: '서울 날씨', queries: ['서울 날씨', '부산 날씨'] } },
          { query: 'open', action: { type: 'openPage', url: 'https://example.org/weather' } },
          { query: 'find', action: { type: 'findInPage', url: 'https://example.org/forecast', pattern: '강수량' } },
          { query: '', action: { type: 'search', query: '일출 시간', queries: [] } },
          { query: '내일 미세먼지', action: { type: 'search', query: null, queries: null } },
        ].map((it, i) => ({ type: 'webSearch', id: `web-${i}`, ...it }));
        const send = (method, item) => notify(method, { threadId: thread.id, turnId: 't-1', item });
        const initial = ['처음부터 있는 검색어', '한강'];
        for (const [i, item] of items.entries()) send('item/started', { ...item, query: initial[i] ?? '', action: { type: 'other' } });
        const finish = () => {
          if (process.env.FAKE_CODEX_WEB_WAIT && !fs.existsSync(process.env.FAKE_CODEX_WEB_WAIT)) return setTimeout(finish, 30);
          for (const item of items.reverse()) send('item/completed', item);
          notify('turn/completed', { threadId: thread.id, turn: { id: 't-1', status: 'completed', error: null, items: [] } });
        };
        finish();
        return;
      }
      if (text === 'tools') { // 도구 줄 (toolCard.test.ts) — 명령 성공·실패, 파일 변경, 다른 MCP 도구를 승인 없이 차례로
        const items = [
          { type: 'commandExecution', id: 'cx-ok', command: 'echo hi', cwd: thread.cwd, status: 'completed', exitCode: 0, aggregatedOutput: 'hi' },
          { type: 'commandExecution', id: 'cx-bad', command: 'false', cwd: thread.cwd, status: 'failed', exitCode: 1, aggregatedOutput: '' },
          { type: 'fileChange', id: 'fc-1', status: 'completed', changes: [{ path: `${thread.cwd}/a.txt`, kind: { type: 'add' }, diff: '' }, { path: `${thread.cwd}/b.txt`, kind: { type: 'update', move_path: null }, diff: '' }] },
          { type: 'mcpToolCall', id: 'mcp-1', server: 'srv', tool: 'look', arguments: { q: 1 }, status: 'completed', result: { content: [] } },
        ];
        for (const item of items) { notify('item/started', { threadId: thread.id, turnId: 't-1', item: { ...item, status: 'inProgress' } }); notify('item/completed', { threadId: thread.id, turnId: 't-1', item }); }
        notify('item/agentMessage/delta', { threadId: thread.id, turnId: 't-1', itemId: 'msg-1', delta: 'done' });
        notify('turn/completed', { threadId: thread.id, turn: { id: 't-1', status: 'completed', error: null, durationMs: 3, items: [] } });
        return;
      }
      if (text === 'ws' || text === 'no-call') {
        wsTurn(text).then(() => {
          notify('item/agentMessage/delta', { threadId: thread.id, turnId: 't-1', itemId: 'msg-1', delta: 'done' });
          notify('turn/completed', { threadId: thread.id, turn: { id: 't-1', status: 'completed', error: null, durationMs: 3, items: [] } });
        }, (e) => notify('turn/completed', { threadId: thread.id, turn: { id: 't-1', status: 'failed', error: { message: String(e) }, durationMs: 3, items: [] } }));
        return;
      }
      notify('item/reasoning/summaryTextDelta', { threadId: thread.id, turnId: 't-1', itemId: 'rs-1', delta: 'thinking', summaryIndex: 0 });
      notify('item/agentMessage/delta', { threadId: thread.id, turnId: 't-1', itemId: 'msg-1', delta: `echo:${text.slice(0, 20)}` });
      notify('item/agentMessage/delta', { threadId: thread.id, turnId: 't-1', itemId: 'msg-1', delta: `policy=${m.params.approvalPolicy} reviewer=${m.params.approvalsReviewer} sandbox=${m.params.sandboxPolicy?.type}` });
      notify('item/started', { threadId: thread.id, turnId: 't-1', item: { type: 'commandExecution', id: 'exec-1', command: 'touch x', cwd: thread.cwd, status: 'inProgress' } });
      if (m.params.approvalsReviewer === 'auto_review') notify('item/autoApprovalReview/completed', { threadId: thread.id, turnId: 't-1', reviewId: 'rv-1', targetItemId: 'exec-1', decisionSource: 'agent', review: { status: 'denied', riskLevel: 'high', userAuthorization: 'low', rationale: 'too risky' }, action: { type: 'command', source: 'unifiedExec', command: 'touch x', cwd: thread.cwd } });
      out({ jsonrpc: '2.0', id: reqId, method: 'item/commandExecution/requestApproval', params: { kind: 'command', threadId: thread.id, turnId: 't-1', itemId: 'exec-1', command: 'touch x', cwd: thread.cwd, reason: 'outside sandbox', approvalPolicy: m.params.approvalPolicy, sandboxPolicy: m.params.sandboxPolicy } });
      return;
    }
    case 'turn/interrupt': if (process.env.FAKE_CODEX_IGNORE_INTERRUPT) return; reply({}); notify('turn/completed', { threadId: thread.id, turn: { id: 't-1', status: 'interrupted', error: null, durationMs: 1, items: [] } }); return;
    default: return out({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: `unknown ${m.method}` } });
  }
});
