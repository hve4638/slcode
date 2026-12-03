// 구독자가 받는 중에 낸 이벤트의 순서 (ticket slcode-notify-ask-running) — core 는 idle 을 받자마자 밀린 메일을 넣어 turn.start·running 을 낸다.
// 뒤쪽 구독자(카드 attach)도 기록과 같은 순서(idle → turn.start → running)로 받아야 도는 세션을 idle 로 그리지 않는다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AgentSession } from '../src/base.ts';
import type { CoreEvent, LoggedEvent } from '../src/protocol.ts';

class Probe extends (AgentSession as any) {
  constructor(appended: LoggedEvent[]) { super({ meta: { id: 'probe', raw: false }, lastSeq: 0, append: (e: LoggedEvent) => appended.push(e) }); }
  fire(ev: CoreEvent) { this.emit(ev); }
}

test('구독자가 받는 중에 낸 이벤트는 지금 이벤트를 모두에게 낸 뒤에 — 모든 구독자가 기록 순서로 받는다', () => {
  const appended: LoggedEvent[] = [];
  const s = new Probe(appended) as any;
  const first: string[] = [], last: string[] = [];
  const name = (e: LoggedEvent) => (e.ev.kind === 'session.state' ? e.ev.state : e.ev.kind);
  // core 처럼 — idle 을 받으면 밀린 메일로 새 턴
  s.onEvent((e: LoggedEvent) => {
    first.push(name(e));
    if (e.ev.kind === 'session.state' && e.ev.state === 'idle') {
      s.fire({ kind: 'turn.start', text: 'mail', origin: 'mail' });
      assert.equal(s.state, 'idle');
      s.fire({ kind: 'session.state', state: 'running' });
      assert.equal(s.state, 'running', 'state 는 emit 때 바로 바뀐다 — core 의 mailCalm·busy 가 본다');
    }
  });
  s.onEvent((e: LoggedEvent) => last.push(name(e))); // 카드 attach 처럼 나중에 붙은 구독자
  s.fire({ kind: 'session.state', state: 'running' });
  s.fire({ kind: 'session.state', state: 'idle' });
  const want = ['running', 'idle', 'turn.start', 'running'];
  assert.deepEqual(first, want);
  assert.deepEqual(last, want);
  assert.deepEqual(appended.map(name), want);
  assert.deepEqual(appended.map((e) => e.seq), [1, 2, 3, 4]);
});
