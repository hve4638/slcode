// raw 보기 (ticket slcode-inspect-raw-chat) — inspect 기록 하나를 화면 모델로 바꾸는 부분(web/raw.js rawModel·pickCall). 요청에 실린 글이 바뀌지 않고,
// 역할·블록 type·넣은 곳이 맞고, tool_result 가 든 user 메시지가 상자(보낸 쪽)인지 본다. Codex(OpenAI Responses)의 input 도 같은 규칙으로.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickCall, rawModel } from '../web/raw.js';

const ctx = { g: { vendor: 'claude', mcp: [], agentPlugins: [] }, src: null, blocks: null };
const rec = (request: unknown, response: unknown, more: Record<string, unknown> = {}) => ({
  n: 7, at: 1000, ms: 5, method: 'POST', path: '/v1/messages?beta=true', model: 'claude-x', status: 200, reqBytes: 10, resBytes: 10,
  reqHeaders: { 'anthropic-beta': ['a', 'b'], 'x-api-key': 'sk-ant-api03-…(redacted)' }, resHeaders: {}, request: JSON.stringify(request), response: JSON.stringify(response), ...more,
});
const reminder = '<system-reminder>\nToday\'s date is 2026-12-04.\n</system-reminder>';
const hook = '<system-reminder>\nUserPromptSubmit hook additional context: 훅 글\n</system-reminder>';
const mail = '<slcode-message id="a1" from="unknown" kind="message">\n안녕\n</slcode-message>';
const tool = { name: 'mcp__slcode__BackgroundStop', description: 'Stop a task', input_schema: { type: 'object', properties: { id: { type: 'string' } } } };

test('raw 보기: Anthropic 요청 — 본문의 키를 낱값·system·tools·messages 로 나누고 글은 그대로', () => {
  const req = {
    model: 'claude-x', max_tokens: 100, stream: true,
    system: [{ type: 'text', text: 'You are Claude Code.', cache_control: { type: 'ephemeral' } }],
    tools: [{ name: 'Bash', description: 'Run', input_schema: { type: 'object' } }, tool],
    messages: [
      { role: 'user', content: [{ type: 'text', text: reminder }, { type: 'text', text: hook }, { type: 'text', text: '직접 쓴 글' }] },
      { role: 'assistant', content: [{ type: 'thinking', thinking: '생각', signature: 'x'.repeat(300) }, { type: 'text', text: '답' }, { type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: 'ls' } }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'a.txt', is_error: false }, { type: 'text', text: mail }] },
    ],
  };
  const m = rawModel(rec(req, { role: 'assistant', content: [{ type: 'text', text: '끝' }], stop_reason: 'end_turn' }), ctx)!;
  assert.deepEqual(m.keys, ['model', 'max_tokens', 'stream', 'system', 'tools', 'messages'], '보낸 키 순서');
  assert.deepEqual(m.params, [['model', '"claude-x"'], ['max_tokens', '100'], ['stream', 'true']]);
  assert.deepEqual(m.headers[0], ['anthropic-beta', 'a, b']);
  assert.deepEqual(m.sections.map((s: any) => s.key), ['system', 'tools']);
  assert.deepEqual(m.sections[0].rows[0].meta, [['cache_control', '{"type":"ephemeral"}']], '본문이 아닌 키는 본문 위 줄로');
  // 도구는 보낸 JSON 그대로 — 크기는 보낸 꼴(줄바꿈 없는 JSON)
  const t = m.sections[1].rows[1];
  assert.deepEqual(JSON.parse(t.text), tool);
  assert.equal(t.size, JSON.stringify(tool).length);
  assert.deepEqual([m.sections[1].rows[0].who, t.who, t.type], ['Claude Code', 'slcode', 'tools[1]']);
  // 메시지 — 역할과 자리, 블록마다 넣은 곳·type, 글은 그대로
  const g = m.messages.groups;
  assert.deepEqual(g.map((x: any) => [x.role, x.path, x.boxed]), [['user', 'messages[0]', true], ['assistant', 'messages[1]', false], ['user', 'messages[2]', true]]);
  assert.deepEqual(g[0].rows.map((r: any) => [r.who, r.kind, r.type]), [['Claude Code', 'added', 'text'], ['훅', 'hook', 'text'], ['직접 입력', 'human', 'text']]);
  assert.equal(g[0].rows[1].text, hook, '태그까지 글자 그대로');
  assert.deepEqual(g[1].rows.map((r: any) => [r.who, r.type]), [['모델 생각', 'thinking'], ['모델 답변', 'text'], ['도구 호출', 'tool_use']]);
  assert.equal(g[1].rows[0].text, '생각');
  assert.deepEqual(g[1].rows[0].meta, [['signature', '(300자)']], '긴 값은 길이만');
  assert.deepEqual(JSON.parse(g[1].rows[2].text), { command: 'ls' });
  assert.deepEqual(g[1].rows[2].meta, [['id', 'toolu_1'], ['name', 'Bash']]);
  // tool_result 는 user 메시지 안에 — 상자(보낸 쪽) 안의 줄
  assert.deepEqual(g[2].rows.map((r: any) => [r.who, r.type, r.text]), [['도구 결과', 'tool_result', 'a.txt'], ['slcode', 'text', mail]]);
  assert.deepEqual(g[2].rows[0].meta, [['tool_use_id', 'toolu_1'], ['is_error', 'false']]);
  assert.equal(m.response.note, 'stop_reason end_turn');
  assert.deepEqual(m.response.groups.map((x: any) => [x.role, x.path, x.boxed, x.rows[0].text]), [['assistant', 'response', false, '끝']]);
});

test('raw 보기: system 이 문자열이거나 응답이 JSON 이 아니어도 그린다, base64 는 생략한다', () => {
  const img = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'A'.repeat(5000) } };
  const m = rawModel(rec({ model: 'x', system: '지시', messages: [{ role: 'user', content: [img] }, { role: 'user', content: '문자열 내용' }] }, null, { response: 'upstream error' }), ctx)!;
  assert.equal(m.sections[0].rows[0].text, '지시');
  assert.match(m.messages.groups[0].rows[0].text, /"data": "\(5,000자 생략\)"/);
  assert.deepEqual(m.messages.groups[1].rows.map((r: any) => [r.who, r.text]), [['직접 입력', '문자열 내용']]);
  assert.equal(m.response.groups, null);
  assert.equal(m.response.text, 'upstream error');
  assert.equal(rawModel(rec({ input_tokens: 5 }, {}), ctx), null, '메시지 요청이 아니면 그리지 않는다');
});

test('raw 보기: Codex(OpenAI Responses) — instructions·tools·input, 증분 요청은 다시 만든 전체 요청으로', () => {
  const full = {
    model: 'gpt-x', instructions: 'You are Codex.', stream: true,
    tools: [{ type: 'function', name: 'shell', description: 'Run', parameters: {} }],
    input: [
      { type: 'message', role: 'developer', content: [{ type: 'input_text', text: '<permissions instructions>\n…' }] },
      { type: 'message', role: 'user', content: [{ type: 'input_text', text: '<environment_context>\n  <cwd>/w</cwd>\n</environment_context>' }, { type: 'input_text', text: '안녕' }] },
      { type: 'reasoning', summary: [{ type: 'summary_text', text: '생각' }], encrypted_content: 'e'.repeat(200) },
      { type: 'function_call', name: 'shell', arguments: '{"command":"ls"}', call_id: 'call_1' },
      { type: 'function_call_output', call_id: 'call_1', output: 'a.txt' },
    ],
  };
  const m = rawModel(rec({ type: 'response.create', input: [] }, { status: 'completed', output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '끝' }] }] },
    { method: 'WS', path: '/backend-api/codex/responses', requestFull: JSON.stringify(full) }), { ...ctx, g: { vendor: 'codex', mcp: [], agentPlugins: [] } })!;
  assert.deepEqual(m.sections.map((s: any) => [s.key, s.rows[0].who]), [['instructions', 'Codex'], ['tools', 'Codex']]);
  assert.deepEqual(m.params.map(([k]: [string]) => k), ['model', 'stream']);
  assert.equal(m.messages.key, 'input');
  const g = m.messages.groups;
  assert.deepEqual(g.map((x: any) => [x.role, x.path, x.boxed]),
    [['developer', 'input[0]', true], ['user', 'input[1]', true], ['reasoning', 'input[2]', false], ['function_call', 'input[3]', false], ['function_call_output', 'input[4]', true]]);
  assert.deepEqual(g[1].rows.map((r: any) => [r.who, r.kind]), [['Codex', 'added'], ['직접 입력', 'human']]);
  assert.deepEqual([g[2].rows[0].who, g[3].rows[0].who, g[3].rows[0].text, g[4].rows[0].who, g[4].rows[0].text], ['모델 생각', '도구 호출', '{"command":"ls"}', '도구 결과', 'a.txt']);
  assert.deepEqual(g[3].rows[0].meta, [['name', 'shell'], ['call_id', 'call_1']]);
  assert.equal(m.response.note, 'completed');
  assert.deepEqual(m.response.groups.map((x: any) => [x.role, x.path, x.rows[0].who, x.rows[0].text]), [['assistant', 'output[0]', '모델 답변', '끝']]);
});

test('raw 보기: 턴의 호출 중 도구가 실린 마지막 메시지 요청을 고른다', () => {
  const chat = (n: number, tools: unknown[]) => ({ rec: { n }, req: { messages: [], tools } });
  assert.equal(pickCall([chat(1, [{}]), chat(2, [{}]), chat(3, []), { rec: { n: 4 }, req: { input_tokens: 5 } }])!.rec.n, 2, '제목 생성 같은 부수 요청·메시지가 아닌 요청은 건너뛴다');
  assert.equal(pickCall([chat(1, []), { rec: { n: 2 }, req: null }])!.rec.n, 1, '도구가 실린 요청이 없으면 마지막 메시지 요청');
  assert.equal(pickCall([{ rec: { n: 1 }, req: null }]), null);
});
