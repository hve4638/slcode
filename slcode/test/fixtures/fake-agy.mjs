// 가짜 agy — `agy acp` 의 줄 단위 JSON-RPC 와 `agy -p /usage --output-format json` 을 흉내 낸다 (테스트용, 모델 호출 없음).
// 응답 모양은 agy 1.5.16 실측(2026-11-29, ticket slcode-antigravity-vendor)을 따른다.
// FAKE_AGY_LOG(또는 --log=)면 받은 요청(method·params)과, session/new·resume 에서 띄운 MCP 서버의 tools/list 결과를 그 파일에 한 줄씩 남긴다.
// FAKE_AGY_CMDS=<ms> 면 명령 목록(available_commands_update)을 session/new·resume 응답 그만큼 뒤에, none 이면 보내지 않는다 (기본 5ms)
// FAKE_AGY_NOAUTH=<1+지연 ms> 면 session/new 가 그만큼 뒤 -32000 로그인 필요로 실패한다 (로그인하지 않은 agy).
// FAKE_AGY_NO_AUTO 면 목록에는 있는 auto 모드를 적용할 때 거절한다.
// session/resume 은 sessionId 가 gone 이면 대화가 없다고 실패한다. 프롬프트 글로 턴을 고른다:
//   (기본) run_command 도구 + 승인 요청(mode auto 면 묻지 않는다) → 'echo:<글>' 'decision=<optionId|cancelled|auto>'
//   auth → -32000 로그인 필요, ask → interaction_ 질문, slcodetool → slcode MCP 도구 FlowNext 승인 요청(1.5.28 의 call_mcp_tool 모양), slow → session/cancel 까지 기다린다
// AGY_LLM_GATEWAY_URL(게이트웨이 모드)이면 session/prompt 에 그 주소로 genai 요청 둘(제목 짓기 — 도구 없음, 본 요청 — systemInstruction 에 받은 append)을 보내고, 기동 env·인자를 로그에 {gateway} 로 남긴다
import fs from 'node:fs';
import readline from 'node:readline';
import { spawn } from 'node:child_process';

// 로그 파일 — env 또는 인자 --log=<파일> (게이트웨이 모드의 캡처는 사용자 env 를 넘기지 않아 인자로 받는다)
const LOG = process.env.FAKE_AGY_LOG ?? process.argv.find((a) => a.startsWith('--log='))?.slice(6);
const log = (o) => { if (LOG) fs.appendFileSync(LOG, JSON.stringify(o) + '\n'); };
const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');

if (process.argv.includes('/usage')) {
  out({ conversation_id: '', status: 'SUCCESS', num_turns: 0, command: { name: 'usage', data: { groups: [
    { name: 'Gemini Models', description: 'Models within this group: Fake Flash, Fake Pro', buckets: [
      { id: 'gemini-weekly', window: 'weekly', remaining_fraction: 0.75, reset_time: '2026-12-04T09:37:26Z' },
      { id: 'gemini-5h', window: '5h', remaining_fraction: 0.9, reset_time: '2026-11-29T09:08:06Z' }] },
    { name: 'Claude and GPT models', description: 'Models within this group: Fake Claude', buckets: [
      { id: '3p-weekly', window: 'weekly', remaining_fraction: 1, reset_time: '1970-01-01T00:00:00Z' },
      { id: '3p-5h', window: '5h', remaining_fraction: 1, reset_time: '1970-01-01T00:00:00Z' }] }] } } });
  process.exit(0);
}

const state = { model: 'fake-flash', thought: 'high', mode: 'default' };
const config = () => [
  { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: state.model, options: [{ value: 'fake-flash', name: 'Fake Flash' }, { value: 'fake-pro', name: 'Fake Pro' }, { value: 'fake-claude', name: 'Fake Claude' }] },
  { id: 'thought_level', name: 'Thinking Level', category: 'thought_level', type: 'select', currentValue: state.thought, options: ['low', 'medium', 'high'].map((v) => ({ value: v, name: v })) },
  { id: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: state.mode, options: ['default', 'accept-edits', 'auto', 'plan'].map((v) => ({ value: v, name: v })) },
];
let sid = null, rid = 0, cancel = null, append = '';
const GW = process.env.AGY_LLM_GATEWAY_URL;
if (GW) log({ gateway: { home: process.env.HOME, args: process.argv.slice(2), model: process.env.AGY_LLM_GATEWAY_MODELS, key: !!process.env.AGY_LLM_GATEWAY_API_KEY, userEnv: Object.keys(process.env).filter((k) => k.startsWith('SE_')) } });
const post = (body) => fetch(`${GW}/v1beta/models/${process.env.AGY_LLM_GATEWAY_MODELS}:streamGenerateContent?alt=sse`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer x' }, body: JSON.stringify(body) }).catch(() => {});
const waits = new Map();
const update = (u) => out({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: sid, update: u } });
const ask = (params) => new Promise((r) => { const id = String(++rid); waits.set(id, r); out({ jsonrpc: '2.0', id, method: 'session/request_permission', params: { sessionId: sid, ...params } }); });
const picked = (res) => (res?.outcome?.outcome === 'selected' ? res.outcome.optionId : 'cancelled');
const ALLOW = [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }, { optionId: 'deny', name: 'Deny', kind: 'reject_once' }];

/** 받은 MCP 서버를 띄워 tools/list 를 물어 로그에 — mcpMain 이 실제로 도구를 내놓는지 본다 */
function probeMcp(servers) {
  for (const s of servers ?? []) {
    const env = { ...process.env, ...Object.fromEntries((s.env ?? []).map((e) => [e.name, e.value])) };
    const p = spawn(s.command, s.args, { env, stdio: ['pipe', 'pipe', 'ignore'] });
    readline.createInterface({ input: p.stdout }).on('line', (l) => {
      const m = JSON.parse(l);
      if (m.id === 1) p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }) + '\n');
      if (m.id === 2) { log({ mcp: s.name, tools: m.result.tools.map((t) => t.name), schema: m.result.tools[0]?.inputSchema?.type }); p.stdin.end(); }
    });
    p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'antigravity-client', version: '0' } } }) + '\n');
  }
}

const session = () => ({ sessionId: sid, modes: { currentModeId: state.mode, availableModes: ['default', 'accept-edits', 'auto', 'plan'].map((id) => ({ id, name: id })) }, configOptions: config(), _meta: { antigravity: { tier: { name: 'Fake Pro' } } } });
const CMDS = process.env.FAKE_AGY_CMDS ?? '5';
const afterOpen = () => {
  if (CMDS !== 'none') setTimeout(() => update({ sessionUpdate: 'available_commands_update', availableCommands: [{ name: 'goal', description: 'Run until the goal is done.' }, { name: 'compact', description: 'Compact the conversation now.' }] }), Number(CMDS));
  setTimeout(() => update({ sessionUpdate: 'usage_update', used: 0, size: 1048576 }), 5);
};

async function turn(id, text) {
  if (GW) {
    await post({ systemInstruction: { parts: [{ text: 'You are a conversation title generator.' }] }, contents: [{ role: 'user', parts: [{ text }] }] });
    await post({ systemInstruction: { role: 'user', parts: [{ text: `FAKE AGY BASE PROMPT\n\n${append}` }] }, contents: [{ role: 'user', parts: [{ text: `<USER_REQUEST>\n${text}\n</USER_REQUEST>` }] }], tools: [{ functionDeclarations: [{ name: 'run_command' }, { name: 'mcp_slcode_FlowNext' }] }] });
    return; // 게이트웨이가 오류로 답하면 agy 는 재시도한다 — 턴을 끝내지 않는다
  }
  if (text === 'auth') return out({ jsonrpc: '2.0', id, error: { code: -32000, message: 'Authentication required' } });
  const done = (stopReason) => out({ jsonrpc: '2.0', id, result: { stopReason, usage: { inputTokens: 100, outputTokens: 7, cachedReadTokens: 30, cachedWriteTokens: 0, thoughtTokens: 0, totalTokens: 137 } } });
  const say = (t) => update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: t } });
  if (text === 'slow') { await new Promise((r) => { cancel = r; }); cancel = null; return done('cancelled'); }
  if (text === 'ask') {
    const r = await ask({ toolCall: { toolCallId: 'interaction_1', title: 'Pick a color', status: 'pending' }, options: [{ optionId: 'r', name: 'Red', kind: 'allow_once' }, { optionId: 'b', name: 'Blue', kind: 'allow_once' }] });
    say(`picked=${picked(r)}`); return done('end_turn');
  }
  if (text === 'slcodetool') {
    // agy 1.5.28 의 MCP 호출 모양 (2026-12-11 실측) — name call_mcp_tool·kind execute, 입력은 ServerName·ToolName·Arguments, 끝나면 결과 글이 content·rawOutput 에
    const call = { ServerName: 'slcode', ToolName: 'FlowNext', Arguments: { next: 'ship:go' } };
    const tc = { toolCallId: 'call_2', name: 'call_mcp_tool', args: call, status: 'pending', kind: 'execute', title: 'MCP Tool FlowNext', rawInput: call };
    update({ sessionUpdate: 'tool_call', ...tc, status: 'in_progress' });
    const r = await ask({ toolCall: tc, options: ALLOW });
    update({ sessionUpdate: 'tool_call_update', ...tc, status: 'completed', rawOutput: 'flow moved', content: [{ type: 'content', content: { type: 'text', text: 'flow moved' } }] });
    say(`decision=${picked(r)}`); return done('end_turn');
  }
  update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'thinking' } });
  const tc = { toolCallId: 'call_1', name: 'run_command', args: { CommandLine: 'echo hi' }, kind: 'execute', title: 'echo hi', rawInput: { CommandLine: 'echo hi', WaitMsBeforeAsync: 5000 } };
  update({ sessionUpdate: 'tool_call', ...tc, status: 'in_progress' });
  const decision = state.mode === 'auto' ? 'auto' : picked(await ask({ toolCall: { ...tc, status: 'pending' }, options: ALLOW }));
  if (decision === 'allow' || decision === 'auto') update({ sessionUpdate: 'tool_call_update', ...tc, status: 'completed', rawOutput: { output: 'Created At: 2026-11-29T13:08:09+09:00\nCompleted At: 2026-11-29T13:08:09+09:00\nCommand exited with code 0.\n\nCommand output:\nhi\r\n', exit_code: 0 } });
  else update({ sessionUpdate: 'tool_call_update', ...tc, status: 'failed' });
  update({ sessionUpdate: 'usage_update', used: 2000, size: 1048576 });
  say(`echo:${text}`); say(` decision=${decision}`);
  done('end_turn');
}

readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line);
  if (m.method) log({ method: m.method, params: m.params });
  if (m.id !== undefined && !m.method) { const w = waits.get(String(m.id)); waits.delete(String(m.id)); w?.(m.result); return; }
  switch (m.method) {
    case 'initialize': return out({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {} }, _meta: { antigravity: { tier: true, systemPrompt: { append: true } } } }, agentInfo: { name: 'Fake Antigravity', version: '9.9.9' }, authMethods: [] } });
    case 'session/new': if (process.env.FAKE_AGY_NOAUTH) return void setTimeout(() => out({ jsonrpc: '2.0', id: m.id, error: { code: -32000, message: 'Authentication required' } }), Number(process.env.FAKE_AGY_NOAUTH) - 1);
      sid = 'conv-1'; append = m.params._meta?.antigravity?.systemPrompt?.append ?? ''; probeMcp(m.params.mcpServers); out({ jsonrpc: '2.0', id: m.id, result: session() }); return afterOpen();
    case 'session/resume':
      if (m.params.sessionId === 'gone') return out({ jsonrpc: '2.0', id: m.id, error: { code: -32603, message: 'conversation not found' } });
      sid = m.params.sessionId; probeMcp(m.params.mcpServers); out({ jsonrpc: '2.0', id: m.id, result: session() }); return afterOpen();
    case 'session/set_config_option':
      if (m.params.configId === 'model') state.model = m.params.value; else if (m.params.configId === 'thought_level') state.thought = m.params.value; else if (m.params.configId === 'mode') state.mode = m.params.value;
      update({ sessionUpdate: 'config_option_update', configOptions: config() });
      return out({ jsonrpc: '2.0', id: m.id, result: { configOptions: config() } });
    case 'session/set_mode':
      if (process.env.FAKE_AGY_NO_AUTO && m.params.modeId === 'auto') return out({ jsonrpc: '2.0', id: m.id, error: { code: -32602, message: 'auto is not available' } });
      state.mode = m.params.modeId; update({ sessionUpdate: 'current_mode_update', currentModeId: state.mode }); return out({ jsonrpc: '2.0', id: m.id, result: {} });
    case 'session/prompt': return void turn(m.id, m.params.prompt.find((b) => b.type === 'text')?.text ?? '');
    case 'session/cancel': for (const [id, w] of waits) { waits.delete(id); w({ outcome: { outcome: 'cancelled' } }); } cancel?.(); return;
    default: if (m.id !== undefined) out({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: `no ${m.method}` } });
  }
});
