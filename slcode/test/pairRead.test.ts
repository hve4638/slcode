// ReadPair 정리본과 기억 (ticket slcode-dual-chat-reader) — 정리본 규칙, 겹친 범위, 도는 턴의 뒷부분, 되돌림, again, 자기 참조 줄이기, 도구 handler
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PairReader } from '../src/pairRead.ts';
import { EventLog, type SessionMeta } from '../src/eventLog.ts';
import { corePaths } from '../src/paths.ts';
import { pairTools } from '../src/teamTools.ts';
import { formatMail } from '../src/mail.ts';
import type { CoreEventBody, LoggedEvent } from '../src/protocol.ts';

const MAIN = { id: 'mmmm0001', title: 'main', side: 'main' as const };
let seq = 0;
const ev = (body: CoreEventBody): LoggedEvent => ({ seq: ++seq, at: 0, ev: body });
const start = (text: string, origin: string | null = null) => ev({ kind: 'turn.start', text, origin });
const say = (text: string) => ev({ kind: 'text.delta', text });
const end = () => ev({ kind: 'turn.end', ok: true, error: null, interrupted: false, costUsd: null, durationMs: null, usage: null } as CoreEventBody);
const tool = (id: string, name: string, input: unknown, parent?: string) => ev({ kind: 'tool.start', toolUseId: id, name, input, ...(parent ? { parent } : {}) });
const done = (id: string, ok: boolean, summary: string, parent?: string) => ev({ kind: 'tool.end', toolUseId: id, ok, summary, ...(parent ? { parent } : {}) });
const turn = (text: string, answer: string) => [start(text), say(answer), end()];

test('웹 검색의 완료 입력은 같은 도구 줄에 표시하고 시작을 이미 읽은 짝에게도 전달한다', () => {
  const events = [start('날씨'), tool('w', 'WebSearch', null)];
  const reader = new PairReader('pppp0001');
  reader.read(MAIN, events);
  events.push(ev({ kind: 'tool.end', toolUseId: 'w', ok: true, summary: 'completed', input: { query: '서울 날씨' } }), end());
  assert.match(reader.read(MAIN, events).text, /WebSearch 서울 날씨/);
  const detail = reader.read(MAIN, events, { detail: true }).text;
  assert.equal(detail.match(/WebSearch/g)?.length, 1);
  assert.match(detail, /WebSearch 서울 날씨\n    input: {"query":"서울 날씨"}/);
});

test('정리본: 사용자 말·글은 그대로, 도구는 한 줄, 실패는 ✗, 질문은 고른 답, 생각·서브에이전트 안·성공 결과는 뺀다', () => {
  seq = 0;
  const events = [
    start('대비 경고 옵션 추가해 줘'),
    ev({ kind: 'thinking.delta', text: '음 생각' }),
    say('먼저 기존 '), say('검사 코드를 보겠습니다.'),
    tool('t1', 'Read', { file_path: 'src/contrast.ts', offset: 1 }), done('t1', true, '파일 내용 400자'),
    tool('t2', 'Agent', { description: '테스트 구조 조사', prompt: '긴 지시' }),
    tool('t3', 'Grep', { pattern: 'warnWeak' }, 't2'), done('t3', true, 'x', 't2'),
    ev({ kind: 'text.delta', text: '서브에이전트 글', parent: 't2' }),
    done('t2', true, 'Agent 보고'),
    tool('t4', 'Bash', { command: 'npm test\nmore' }), done('t4', false, 'Exit code 1\n3 failing\n…'),
    tool('t5', 'AskUserQuestion', { questions: [{ question: '기본 임계값을 4.5 로 할까요?' }] }),
    ev({ kind: 'approval.requested', requestId: 'r1', toolUseId: 't5', name: 'AskUserQuestion', input: {}, suggestions: [] }),
    ev({ kind: 'approval.resolved', requestId: 'r1', decision: 'allow', answers: [['4.5 (권장)']] }), done('t5', true, 'User has answered'),
    tool('t6', 'mcp__slcode__ReadPair', { from: 1 }), done('t6', true, '긴 정리본'),
    say('끝났습니다.'), end(),
  ];
  const r = new PairReader('pppp0001').read(MAIN, events);
  assert.equal(r.text, [
    'Main session mmmm0001 (main): turns 1-1.',
    '',
    '## Turn 1',
    '[user] 대비 경고 옵션 추가해 줘',
    '[main] 먼저 기존 검사 코드를 보겠습니다.',
    '  Read src/contrast.ts',
    '  Agent 테스트 구조 조사',
    '  Bash npm test ✗ exit 1 · 3 failing',
    '  AskUserQuestion 기본 임계값을 4.5 로 할까요? → 4.5 (권장)',
    '  ReadPair from: 1',
    '[main] 끝났습니다.',
  ].join('\n'));
  // detail 은 따로 센다 — 생각·성공 결과·입력 전문·서브에이전트 안을 더하고, ReadPair 결과는 넣지 않는다
  const d = new PairReader('pppp0001').read(MAIN, events, { detail: true }).text;
  assert.match(d, /\[thinking\] 음 생각/);
  assert.match(d, /  Read src\/contrast\.ts\n    input: \{"file_path":"src\/contrast\.ts","offset":1\}\n    → 파일 내용 400자/);
  assert.match(d, /    ↳ Grep warnWeak/);
  assert.doesNotMatch(d, /긴 정리본/);
});

test('기억: 겹치면 새 부분만(이미 준 턴은 괄호 한 줄), 도는 턴은 뒷부분만, 다 받았으면 nothing new, again 이면 다시, detail 은 따로', () => {
  seq = 0;
  const events: LoggedEvent[] = [...turn('하나', '일'), ...turn('둘', '이'), start('셋'), say('삼 앞')];
  const r = new PairReader('pppp0001');
  const first = r.read(MAIN, events, { from: 1, to: 2 }).text;
  assert.match(first, /^Main session mmmm0001 \(main\): turns 1-3, turn 3 is in progress\.\n\n## Turn 1\n\[user\] 하나\n\[main\] 일\n\n## Turn 2/);
  const second = r.read(MAIN, events, { from: 1 }).text;
  assert.match(second, /\n\(turns 1-2 already sent\)\n\n## Turn 3 \(in progress\)\n\[user\] 셋\n\[main\] 삼 앞$/);
  events.push(say(' 뒤'), tool('b', 'Bash', { command: 'ls' }), end());
  const third = r.read(MAIN, events).text;
  assert.match(third, /## Turn 3 \(continued\)\n\[main\] 뒤\n  Bash ls$/);
  assert.doesNotMatch(third, /\[user\] 셋/);
  const none = r.read(MAIN, events, { from: 2, to: 3 }).text;
  assert.match(none, /^Main session mmmm0001 \(main\): turns 1-3\.\n\(nothing new; again: true to resend\)$/);
  assert.match(r.read(MAIN, events, { to: 2, again: true }).text, /## Turn 2\n\[user\] 둘/);
  assert.match(r.read(MAIN, events, { to: 2, detail: true }).text, /## Turn 2\n/, 'detail 은 정리본과 따로 센다');
  assert.ok(r.read(MAIN, events, { from: 5 }).isError);
});

test('되돌림: 받은 턴이 사라지면 한 줄 알리고 기억에서 지운다, 받지 않은 턴은 알리지 않는다', () => {
  seq = 0;
  const events: LoggedEvent[] = [...turn('하나', '일'), ...turn('둘', '이'), ...turn('셋', '삼')];
  const r = new PairReader('pppp0001');
  r.read(MAIN, events, { from: 2 });
  events.push(ev({ kind: 'turn.rewound', seq: events[3].seq }), ...turn('새 둘', '새 이'));
  const t = r.read(MAIN, events).text;
  assert.match(t, /^Main session mmmm0001 \(main\): turns 1-2\.\n\(chat rewound from turn 2; turns 2-3 gone, files unchanged\)\n\n## Turn 2\n\[user\] 새 둘/);
  assert.doesNotMatch(r.read(MAIN, events, { from: 1, to: 1 }).text, /rewound/, '한 번만 알린다');
});

test('자기 참조: 읽는 쪽이 보낸 메시지는 [from you] 첫 줄, 인용 묶음은 첫 줄과 줄 수로', () => {
  seq = 0;
  const mail = formatMail({ id: 'a1', from: 'pppp0001', kind: 'mail', ts: 1, body: '이 부분을 쉽게 다시 써 줄래?\n둘째 줄' } as never, 'x · Neon');
  const other = formatMail({ id: 'a2', from: 'zzzz0001', kind: 'mail', ts: 1, body: '남의 메시지' } as never, null);
  const events = [...turn(mail, '네'), start(other, 'mail'), end(), ...turn('> 첫 인용 줄\n> 둘째\n> 셋째\n이게 무슨 뜻이야?', '설명')];
  events[0] = { ...events[0], ev: { kind: 'turn.start', text: mail, origin: 'mail' } };
  const t = new PairReader('pppp0001').read(MAIN, events, { from: 1 }).text;
  assert.match(t, /\[from you\] 이 부분을 쉽게 다시 써 줄래\?\n/);
  assert.match(t, /\[message\] <slcode-message id="a2"/);
  assert.match(t, /\[user\] > 첫 인용 줄 \(3 lines quoted\)\n이게 무슨 뜻이야\?/);
});

test('ReadPair 도구: 짝이 없으면 없다고, 짝(Neon)은 메인을 [main] 으로, 메인은 짝을 [pair] 로 읽는다', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'slcode-pairread-'));
  try {
    const { sessionsDir } = corePaths(dir);
    const meta = (id: string, extra: Partial<SessionMeta> = {}): SessionMeta => ({ id, vendor: 'claude', cwd: '/w', title: id, vendorSessionId: null, createdAt: Date.now(), permissionMode: null, raw: false, ...extra });
    const main = EventLog.create(sessionsDir, meta('mmmm0001'));
    seq = 0; for (const e of turn('메인 질문', '메인 답')) main.append(e); main.close();
    const neon = EventLog.create(sessionsDir, meta('pppp0001', { vendor: 'antigravity', parent: { id: 'mmmm0001', kind: 'pair' } }));
    seq = 0; for (const e of turn('뭐라는 거야?', '쉽게 말하면')) neon.append(e); neon.close();
    EventLog.create(sessionsDir, meta('ssss0001'));
    const call = async (self: string, a: Record<string, unknown> = {}) => {
      const [t] = pairTools({ cli: '', cwd: '/w', env: { SLCODE_DIR: dir, SLCODE_SESSION_ID: self } });
      return ((await (t.handler as (a: unknown, x: unknown) => Promise<{ content: { text: string }[] }>)(a, {})).content[0].text);
    };
    assert.match(await call('ssss0001'), /no pair session/);
    assert.match(await call('pppp0001'), /^Main session mmmm0001 \(mmmm0001\): turns 1-1\.\n\n## Turn 1\n\[user\] 메인 질문\n\[main\] 메인 답$/);
    assert.match(await call('mmmm0001'), /^Pair session pppp0001 \(pppp0001\): turns 1-1\.\n\n## Turn 1\n\[user\] 뭐라는 거야\?\n\[pair\] 쉽게 말하면$/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
