// 입력창 history 가 쓰는 지난 입력 목록과 되돌린 턴의 판정 (ticket slcode-input-history-arrows, slcode-rewind-esc-picker)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { promptTurns, unrewound, visible } from '../src/eventLog.ts';
import type { LoggedEvent } from '../src/protocol.ts';

const log = (list: LoggedEvent['ev'][]): LoggedEvent[] => list.map((ev, i) => ({ seq: i + 1, at: 1000 + i, ev })) as LoggedEvent[];
const turn = (text: string, origin: string | null = null) => ({ kind: 'turn.start', text, origin }) as LoggedEvent['ev'];
const rew = (seq: number) => ({ kind: 'turn.rewound', seq }) as LoggedEvent['ev'];

test('promptTurns: 전문·플러그인 명령, 되돌린 턴은 빠진다', () => {
  const long = 'x'.repeat(500);
  const r = promptTurns(log([
    turn(long),
    { kind: 'agent.command', phase: 'attached', items: [] } as unknown as LoggedEvent['ev'],
    { kind: 'agent.command', plugin: 'p', name: 'p:deploy', args: 'now', outcome: 'ok', ms: 1, messages: [], warnings: [], context: [] } as unknown as LoggedEvent['ev'],
    turn('mail body', 'mail'),
  ]));
  assert.equal(r[0].text, long, '자르지 않는다');
  assert.equal(r[1].text, '/p:deploy now'); assert.equal(r[1].command, true);
  assert.equal(r[2].origin, 'mail');
  const cut = promptTurns(log([turn('a'), turn('b'), rew(2), turn('c')]));
  assert.deepEqual(cut.map((x) => x.text), ['a', 'c']);
});

test('되돌린 턴은 unrewound 에서 빠진다', () => {
  const ev = log([turn('a'), turn('b'), rew(2), turn('c')]);
  assert.equal(unrewound(ev).filter((e) => e.ev.kind === 'turn.start').length, 2);
  assert.equal(visible(ev).filter((e) => e.ev.kind === 'turn.start').length, 2);
});
