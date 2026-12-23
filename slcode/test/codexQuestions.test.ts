import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { serveSession } from '../src/serve.ts';
import { connectSession } from '../src/client.ts';
import type { CoreEvent } from '../src/protocol.ts';

async function worker(t: TestContext, prompt: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sl-questions-'));
  const file = path.join(dir, 'calls');
  const saved = process.env;
  process.env = { ...saved, SLCODE_CODEX_BIN: `${process.execPath} ${path.join(import.meta.dirname, 'fixtures/codex-questions.mjs')}`, QUESTION_LOG: file };
  t.after(() => { process.env = saved; });
  const start = (resume?: string) => serveSession({ dir, cwd: dir, web: false, vendor: 'codex', resume });
  let h = await start(), c = await connectSession(h.sock);
  t.after(async () => { c.close(); await h.close('test'); });
  const id = h.session.id;
  const attach = (limit?: number) => c.request('session.attach', { id, limit });
  const until = async (predicate: (ev: CoreEvent) => boolean) => {
    for (let i = 0; i < 500; i++) {
      const r = await attach();
      if (r.history.some(({ ev }) => predicate(ev))) return r;
      await sleep(20);
    }
    throw Error('event timeout');
  };
  const resume = async () => { c.close(); await h.close('test'); h = await start(id); c = await connectSession(h.sock); };
  const calls = () => fs.readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  await c.request('session.send', { id, text: prompt });
  return { id, attach, until, resume, calls, get client() { return c; } };
}

test('Codex 동기 질문은 승인 대기 상태에서 기존 서버 요청에 답한다', async (t) => {
  const w = await worker(t, 'sync');
  const r = await w.until(ev => ev.kind === 'session.state' && ev.state === 'requires_action');
  assert.equal(r.info.state, 'requires_action');
  assert.equal(r.pending[0].name, 'AskUserQuestion');
  await w.client.request('session.approve', { id: w.id, requestId: r.pending[0].requestId, decision: 'allow', updatedInput: { answers: { '동기 질문': '예' } } });
  await w.until(ev => ev.kind === 'turn.end');
  assert.deepEqual(w.calls().map(m => m.method ?? m.result), ['turn/start', { answers: { s: { answers: ['예'] } } }]);
});

test('Codex 비동기 질문은 하나의 카드로 남고 안내와 일반 답변은 그대로 나온다', async (t) => {
  const w = await worker(t, 'running');
  const r = await w.until(ev => ev.kind === 'text.delta' && ev.text === '일반 답변');
  assert.equal(r.info.state, 'running');
  assert.deepEqual(r.pending, []);
  const evs = r.history.map(e => e.ev);
  assert.deepEqual(evs.filter(e => e.kind === 'text.delta').map(e => e.text), ['계속합니다', '일반 답변']);
  assert.equal(evs.filter(e => e.kind === 'question.asked').length, 1);
  assert.equal(evs.some(e => e.kind.startsWith('approval.') || e.kind === 'question.answered'), false);
  assert.deepEqual(w.calls().map(m => m.method), ['turn/start']);
});

const answers = ['전체', '한글, test'];
async function question(w: Awaited<ReturnType<typeof worker>>) {
  const r = await w.until(ev => ev.kind === 'question.asked');
  const ev = r.history.find(e => e.ev.kind === 'question.asked')!.ev;
  assert(ev.kind === 'question.asked');
  assert.deepEqual(ev.questions, [{ title: '범위?', options: ['여기', '전체'] }, { title: '이름?', options: null }]);
  return { id: w.id, requestId: ev.requestId, answers };
}

test('작업 중 두 번 제출해도 해당 thread 의 같은 턴에 질문별 답을 한 번 보낸다', async (t) => {
  const w = await worker(t, 'running');
  const p = await question(w);
  await assert.rejects(w.client.request('session.answer', { ...p, id: 'other' }));
  await assert.rejects(w.client.request('session.answer', { ...p, answers: [] }));
  assert.equal((await w.client.request('session.approve', { id: w.id, requestId: p.requestId, decision: 'allow' })).ok, false);
  const results = await Promise.all([w.client.request('session.answer', p), w.client.request('session.answer', p)]);
  assert.equal(results.filter(r => r.ok).length, 1);
  const r = await w.until(e => e.kind === 'question.answered');
  assert.deepEqual(r.history.map(e => e.ev).filter(e => e.kind === 'question.answered'), [{ kind: 'question.answered', requestId: p.requestId, answers }]);
  assert.equal(r.history.filter(e => e.ev.kind === 'turn.start').length, 1);
  assert.deepEqual(w.calls().map(m => m.method), ['turn/start', 'turn/steer']);
  const { params } = w.calls()[1];
  assert.equal(params.threadId, 'worker');
  assert.equal(params.expectedTurnId, 'turn');
  for (const part of ['call_1', '범위?', '이름?', ...answers]) assert.ok(params.input[0].text.includes(part));
});

test('턴이 끝나고 재개해도 답할 수 있고, 보낸 답은 재개 뒤 다시 보내지 않는다', async (t) => {
  const w = await worker(t, 'late');
  await w.until(ev => ev.kind === 'turn.end');
  await w.resume();
  const p = await question(w);
  assert.equal((await w.client.request('session.answer', p)).ok, true);
  await w.resume();
  assert.equal((await w.client.request('session.answer', p)).ok, false);
  assert.deepEqual(w.calls().map(m => m.method), ['turn/start', 'turn/start']);
  assert.equal(w.calls()[1].params.threadId, 'worker');
  assert.ok(w.calls()[1].params.input[0].text.includes(answers[1]));
  assert.deepEqual((await w.attach(1)).history.map(e => e.ev.kind).filter(k => k.startsWith('question.')), ['question.asked', 'question.answered']);
});

test('전송 사이 턴이 끝나 steer 가 명시적으로 거절되면 새 턴으로 답한다', async (t) => {
  const w = await worker(t, 'race');
  assert.equal((await w.client.request('session.answer', await question(w))).ok, true);
  assert.deepEqual(w.calls().map(m => m.method), ['turn/start', 'turn/steer', 'turn/start']);
  assert.deepEqual(w.calls()[1].params.input, w.calls()[2].params.input);
});

test('일반 전송 오류는 답변 처리하거나 새 턴을 열지 않고 다시 답할 수 있다', async (t) => {
  const w = await worker(t, 'reject');
  const p = await question(w);
  await assert.rejects(w.client.request('session.answer', p), /rejected/);
  assert.equal((await w.attach()).history.some(e => e.ev.kind === 'question.answered'), false);
  assert.equal((await w.client.request('session.answer', p)).ok, true);
  assert.deepEqual(w.calls().map(m => m.method), ['turn/start', 'turn/steer', 'turn/steer']);
});

test('미응답 카드가 여럿이면 같은 제목의 질문도 카드 ID와 순서로 구분한다', async (t) => {
  const w = await worker(t, 'multi');
  const r = await w.until(ev => ev.kind === 'text.delta' && ev.text === '계속합니다');
  const ids = r.history.flatMap(({ ev }) => ev.kind === 'question.asked' ? [ev.requestId] : []);
  assert.equal(ids.length, 2);
  const send = (requestId: string, answers: string[]) => w.client.request('session.answer', { id: w.id, requestId, answers });
  await assert.rejects(send(ids[1], ['하나', '  ']));
  assert.equal((await send(ids[1], ['하나', '둘'])).ok, true);
  await w.until(ev => ev.kind === 'turn.end');
  assert.equal((await send(ids[0], answers)).ok, true);
  const calls = w.calls();
  assert.match(calls[1].params.input[0].text, /call_2.*이름\?.*하나.*이름\?.*둘/s);
  assert.match(calls[2].params.input[0].text, /call_1.*범위\?.*전체/s);
});
