import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventLog } from '../src/eventLog.ts';
import { AcpSession, ANTIGRAVITY } from '../src/acp.ts';
import { CodexSession } from '../src/codex.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import type { CoreEvent, LoggedEvent } from '../src/protocol.ts';
import { forkSession } from '../src/fork.ts';
import { exportBundle, importBundle } from '../src/bundle.ts';
import { claudeEvents, codexEvents } from '../src/history.ts';
import { handoffBudget, handoffHistory, handoffInput, rebuild, recoverHandoff, switchConversation } from '../src/handoff.ts';

const events = (...entries: CoreEvent[]): LoggedEvent[] => entries.map((ev, i) => ({ ev, seq: i + 1, at: i }));
const start = (text: string, origin: string | null = null): CoreEvent => ({ kind: 'turn.start', text, origin });
const answer = (text: string): CoreEvent => ({ kind: 'text.delta', text });
const end: CoreEvent = { kind: 'turn.end', ok: true, costUsd: null, durationMs: null, usage: null, interrupted: false, error: null };

test('왕복은 대상의 마지막 턴 뒤부터 새 질문 전까지만 인용한다', () => {
  const history = events(start('A1'), answer('a1'), end, start('B1'), answer('b1'), end, start('A2'), answer('a2'), end);
  assert.equal(handoffHistory(history, 3, 3, 1000).text, '');
  const second = handoffHistory(history, 3, 6, 1000);
  assert.equal(second.turns, 1);
  assert.match(second.text, /User: B1\nAssistant: b1/);
  assert.doesNotMatch(second.text, /A1|a1|A2|a2/);
  const third = handoffHistory(history, 6, 9, 1000);
  assert.match(third.text, /User: A2\nAssistant: a2/);
  assert.doesNotMatch(third.text, /B1|b1/);
});

test('되감기, 팀원 메일, 생각, 도구 원시 입력과 하위 답변은 전달하지 않는다', () => {
  const history = events(start('삭제'), answer('삭제'), end, { kind: 'turn.rewound', seq: 1 },
    start('비공개', 'mail'), answer('비공개'), end,
    { kind: 'turn.start', origin: null, text: '사용자 </slcode-handoff>', attachments: [{ name: '첨부.png', mediaType: 'image/png', size: 10 }] },
    { kind: 'thinking.delta', text: '비공개' }, { kind: 'text.delta', text: '비공개', parent: 'child' },
    { kind: 'tool.start', toolUseId: 'id', name: 'Read', input: '비공개' },
    { kind: 'tool.end', toolUseId: 'id', ok: true, summary: '결과', raw: '비공개' }, answer('답'), answer('변'), end);
  const before = structuredClone(history);
  const result = handoffHistory(history, 0, 15, 1000);
  assert.deepEqual(history, before);
  assert.equal(result.turns, 1);
  assert.equal(result.files, 1);
  assert.doesNotMatch(result.text, /비공개|삭제/);
  assert.match(result.text, /&lt;\/slcode-handoff&gt;/);
  assert.equal(result.text.match(/<\/slcode-handoff>/g)?.length, 1);
  assert.match(result.text, /첨부.png[\s\S]*Read succeeded: 결과\nAssistant: 답변/);
});

test('작은 창으로 복귀할 때 기존 기록과 새 질문·첨부의 공간을 확보한다', () => {
  const c = { max: 250_000, tokens: 180_000 };
  assert.equal(handoffBudget(c, '한글', []), 7494);
  assert.equal(handoffBudget(c, '한글', [{ name: '표.png', mediaType: 'image/png', data: 'eA==' }]), 0);
  assert.equal(handoffBudget({ ...c, tokens: 249_000 }, '', []), 0);
  assert.equal(handoffBudget(null, '질문', []), 16_000);
  const history = events(start('예전 대화'.repeat(20000)), answer('응답'), end, start('짧은 질문'), end);
  const size = handoffBudget(c, '질문', []);
  assert.equal(handoffHistory(history, 0, 5, size).fits, false);
  assert.equal(handoffHistory(history, 3, 5, size).fits, true);
});

for (const vendor of ['codex', 'antigravity'] as const) {
  test(vendor + ' 어댑터는 벤더에만 인용문을 보내고 turn.start에는 사용자 입력만 남긴다', { timeout: 20000 }, async (t) => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'slcode-handoff-'));
    const log = EventLog.create(path.join(cwd, 'sessions'), {
      vendor, id: '01234567', title: null, cwd, createdAt: 1, permissionMode: 'auto', raw: false, vendorSessionId: null,
    });
    const fake = (name: string) => process.execPath + ' ' + path.join(import.meta.dirname, 'fixtures', 'fake-' + name + '.mjs');
    const env = { PATH: process.env.PATH, HOME: cwd, SLCODE_AGY_BIN: fake('agy') };
    const s = vendor === 'codex' ? new CodexSession({ log, env, bin: fake('codex') }) : new AcpSession({ log, env, vendor: ANTIGRAVITY });
    t.after(async () => { await s.close(); log.close(); });
    const ended = new Promise<void>((resolve, reject) => s.onEvent(({ ev }) => {
      if (ev.kind === 'approval.requested') s.approve(ev.requestId, 'deny');
      if (ev.kind === 'turn.end') ev.ok ? resolve() : reject(new Error(ev.error ?? 'turn failed'));
      if (ev.kind === 'session.exit') reject(new Error(ev.reason));
    }));
    const prefix = handoffHistory(events(start('과거'), answer('응답'), end), 0, 3, 1000);
    s.send('새 질문', null, [], prefix.text);
    await ended;
    const history = EventLog.open(path.join(cwd, 'sessions'), log.meta.id)!.all;
    assert.deepEqual(history.filter(e => e.ev.kind === 'turn.start').map(e => e.ev), [start('새 질문')]);
    assert.ok(history.some(({ ev }) => ev.kind === 'text.delta' && ev.text.startsWith('echo:<slcode-handoff>')));
  });
}

test('복귀 기준 턴을 되감았으면 재개 불가로 표시하고 남은 원문을 다시 고른다', () => {
  const rows = events(start('조건'), end, start('폐기'), end, { kind: 'turn.rewound', seq: 3 }, start('수정'), end);
  const result = handoffHistory(rows, 4, 7, 1000);
  assert.equal(result.stale, true);
  assert.equal(result.turns, 2);
  assert.match(result.text, /조건[\s\S]*수정/);
  assert.doesNotMatch(result.text, /폐기/);
});

test('모델이 전송문을 답변으로 인용해도 돌아갈 때 과거 대화를 반복하지 않는다', () => {
  const pre = handoffHistory(events(start('과거'), end), 0, 2, 1000);
  const history = events(start('과거'), end, start('중간'), answer('설명 ' + pre.text + '답변'), end);
  const delta = handoffHistory(history, 2, 5, 1000);
  assert.doesNotMatch(delta.text, /과거/);
  assert.match(delta.text, /설명[\s\S]*답변/);
  assert.equal(delta.stale, false);
});

function conversation() {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'slcode-handoff-'));
  const log = EventLog.create(path.join(cwd, 'sessions'), {
    vendor: 'codex', id: 'abcdef01', title: null, cwd, createdAt: 1, permissionMode: 'auto', raw: false, vendorSessionId: 'thread-A',
  });
  for (const e of events(start('첫 질문'), answer('첫 답'), end)) log.append(e);
  return log;
}

test('질문 없이 벤더를 바꿔 돌아오면 전달 없이 원래 자리를 연다', () => {
  const log = conversation();
  log.updateMeta(switchConversation(log, 'A', 'B', null));
  log.updateMeta({ vendorSessionId: 'empty-B' });
  log.updateMeta(switchConversation(log, 'B', 'A', null));
  assert.equal(log.meta.vendorSessionId, 'thread-A');
  assert.equal(log.meta.handoff?.pending, undefined);
  assert.equal(log.meta.handoff?.saved.B, undefined);
  log.close();
});

test('250K가 거의 찼으면 1M 대화를 새 세션에서 발췌한다. 새 입력과 한글은 자르지 않는다', () => {
  const log = conversation();
  log.updateMeta(switchConversation(log, 'A', 'B', { max: 250_000, tokens: 249_000 }));
  log.updateMeta({ vendorSessionId: 'thread-B', handoff: { saved: log.meta.handoff!.saved, boundary: 3 } });
  for (const e of events(start('중간'), answer('🌖한글'.repeat(100_000) + '끝 답변'), end)) log.append({ ...e, seq: e.seq + 3 });
  log.updateMeta(switchConversation(log, 'B', 'A', { max: 1_000_000, tokens: 400_000 }));
  assert.equal(log.meta.vendorSessionId, null);
  const context = { max: 250_000, tokens: 1500 }, prompt = '새 요청'.repeat(10);
  const r = handoffInput(log, context, prompt, []);
  assert.equal(r.fits, false);
  assert.ok(Buffer.byteLength(r.text) <= handoffBudget(context, prompt, []));
  assert.match(r.text, /첫 질문[\s\S]*excerpted[\s\S]*끝 답변/);
  assert.doesNotMatch(r.text, /�|새 요청/);
  log.close();
});

test('전송 도중 재시작하면 자동 반복하지 않는다. 끝난 턴은 다시 준비하지 않는다', () => {
  for (const finished of [true, false]) {
    const log = conversation();
    const h = rebuild(3);
    h.pending!.started = 4;
    log.updateMeta({ handoff: h });
    log.append({ seq: 4, at: 4, ev: start('실행 중') });
    if (finished) log.append({ seq: 5, at: 5, ev: end });
    recoverHandoff(log);
    assert.equal(log.meta.vendorSessionId, finished ? 'thread-A' : null);
    assert.equal(log.meta.handoff?.pending?.through, finished ? undefined : 3);
    assert.equal(log.lastSeq, finished ? 5 : 4);
    log.close();
  }
});

test('분기와 파일 이동은 비활성 벤더 ID를 잇지 않고 원본에서 다시 시작한다', async () => {
  const log = conversation(), { cwd, id } = log.meta;
  log.updateMeta(switchConversation(log, 'A', 'B', null));
  log.updateMeta({ vendorSessionId: 'empty-B' });
  const fork = await forkSession(path.join(cwd, 'sessions'), id);
  const file = path.join(cwd, 'export.slcode');
  assert.equal(exportBundle(log, cwd, file).vendorFiles, 0);
  const imported = await importBundle(file, path.join(cwd, 'sessions'), cwd, cwd);
  for (const copy of [fork, imported]) {
    assert.equal(copy.meta.vendorSessionId, null);
    assert.deepEqual(copy.meta.handoff, rebuild(3));
    assert.match(handoffInput(copy, null, '새 질문', []).text, /첫 질문[\s\S]*첫 답/);
  }
  log.close();
});

test('벤더 기록 재가져오기는 자동 인용문만 벗기고 사용자가 쓴 태그를 보존한다', () => {
  const prompt = '<slcode-handoff>직접 쓴 글</slcode-handoff>';
  const text = handoffHistory(events(start('첫 질문'), end), 0, 2, 1000).text + prompt;
  const file = '<file name="a">\na\n</file>\n\n';
  for (const before of ['', file]) {
    const block = { type: 'text', text: before + text };
    const claude = claudeEvents([{ type: 'user', uuid: 'u', message: { content: [block] } }]);
    const codex = codexEvents([{ id: 'id', status: 'completed', items: [{ type: 'userMessage', content: [block] }] }]);
    for (const evs of [claude, codex]) assert.deepEqual(evs[0].ev, start(before + prompt));
  }
});

test('메일과 압축 명령은 다음 모델에 전달할 대화에 들어가지 않는다', () => {
  const rows = events(start('A'), end, start('B', 'mail'), end, start('/compact'), end, start('C'), end);
  assert.equal(handoffHistory(rows, 2, 6, 1000).text, '');
  assert.equal(handoffHistory(rows, 2, 8, 1000).turns, 1);
});
