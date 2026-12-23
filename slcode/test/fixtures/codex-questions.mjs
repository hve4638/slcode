// codex-cli 0.177.3 + 로컬 Responses 에서 실측한 순서. 비동기 질문·안내는 서버 요청 없이 같은 내용의 started·completed 가 온다.
import fs from 'node:fs';
import readline from 'node:readline';

const out = (m) => process.stdout.write(JSON.stringify(m) + '\n');
const threadId = 'worker';
const turnId = 'turn';
const notify = (method, params) => out({ method, params: { threadId, turnId, ...params } });
const finish = () => notify('turn/completed', { turn: { id: turnId, status: 'completed' } });
const message = (id, text, questions = null) => {
  const item = { type: 'agentMessage', id, text, delivery: 'async', phase: 'final_answer', questions };
  notify('item/started', { item });
  notify('item/completed', { item });
  return item;
};
let prompt;
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params, result } = JSON.parse(line);
  const reply = (result) => out({ id, result });
  const fail = (message) => out({ id, error: { code: -32600, message } });
  if (method === 'initialized') return;
  if (method === 'initialize' || method === 'turn/interrupt') return reply({});
  if (method === 'thread/start' || method === 'thread/resume') return reply({ thread: { id: threadId }, model: 'fake' });
  if (method === 'turn/start' || method === 'turn/steer' || result) fs.appendFileSync(process.env.QUESTION_LOG, line + '\n');
  if (id === 'sync') return finish();
  if (method === 'turn/steer') {
    if (prompt === 'race') { finish(); return fail('no active turn to steer'); }
    if (prompt === 'reject') { prompt = 'retry'; return fail('rejected'); }
    reply({ turnId });
    return finish();
  }
  if (method !== 'turn/start') return fail('unsupported');
  prompt = params.input[0].text;
  reply({ turn: { id: turnId } });
  notify('turn/started', { turn: { id: turnId } });
  if (prompt === 'sync') return out({ id: 'sync', method: 'item/tool/requestUserInput', params: { threadId, turnId, itemId: 'q', questions: [{ id: 's', question: '동기 질문' }] } });
  if (!['running', 'late', 'race', 'reject', 'multi'].includes(prompt)) return finish();
  const item = message('call_1', '범위?\n- 여기\n- 전체\n\n이름?', [{ title: '범위?', options: ['여기', '전체'] }, { title: '이름?', options: null }]);
  notify('item/completed', { item }); // 재전송
  notify('item/agentMessage/delta', { itemId: item.id, delta: item.text });
  notify('item/completed', { threadId: 'sibling', item: { ...item, id: 'other' } });
  if (prompt === 'multi') message('call_2', '이름?\n\n이름?', [{ title: '이름?', options: null }, { title: '이름?', options: null }]);
  message('notice', '계속합니다');
  notify('item/completed', { item: { type: 'agentMessage', id: 'normal', text: '일반 답변' } });
  if (prompt === 'late') finish();
});
