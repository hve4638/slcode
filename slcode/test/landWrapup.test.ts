// ticket worker-land-wrapup. 임시 HOME·상태·git 안에서 빌드한 CLI와 가짜 Codex만 쓴다.
// core와 client는 import 때 env를 잡으므로 격리한 뒤 읽는다.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import net, { type AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';
import type { CoreOptions } from '../src/core.ts';
import { TEAM_PRESETS, type LoggedEvent } from '../src/protocol.ts';
import { createWorktree } from '../src/worktree.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sl-land-'));
const dir = path.join(root, 'state'), pkg = path.resolve(import.meta.dirname, '..');
fs.writeFileSync(path.join(root, 'slcode'), `#!/bin/sh\nexec "${process.execPath}" "${pkg}/dist/cli.js" "$@"\n`, { mode: 0o755 });
Object.assign(process.env, {
  HOME: root, CODEX_HOME: path.join(root, '.codex'), SLCODE_DIR: dir, SLCODE_BUILTIN_DIR: path.join(pkg, 'builtin'), PATH: `${root}:${process.env.PATH}`,
  SLCODE_CODEX_BIN: `${process.execPath} ${pkg}/test/fixtures/fake-codex.mjs`, FAKE_CODEX_MAIL_DONE: '1',
});
const { runCore } = await import('../src/core.ts');
const { connectSession } = await import('../src/client.ts');
const { serveSession } = await import('../src/serve.ts');
const { EventLog } = await import('../src/eventLog.ts');
const { flowText } = await import('../src/flow.ts');
const notice = 'land 처리가 완료됐습니다. 이번 턴이 끝나면 세션이 종료됩니다.';
const team = TEAM_PRESETS.teammate;
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

async function open(t: TestContext, opts: Partial<CoreOptions> = {}) {
  const h = await runCore({ dir, cwd: root, vendor: 'codex', ...opts });
  t.after(() => h.close());
  const c = await connectSession(h.sock), id = h.session.id;
  await c.request('core.own', { pid: process.pid });
  const events: LoggedEvent[] = [];
  const idle = Promise.withResolvers<void>();
  const notified = Promise.withResolvers<void>();
  const ended = Promise.withResolvers<void>();
  c.onEvent(m => {
    if (m.event !== 'session.event') return;
    const e = m.params as LoggedEvent;
    events.push(e);
    if (e.ev.kind === 'session.state' && e.ev.state === 'idle') idle.resolve();
    if (e.ev.kind === 'error' && e.ev.message === notice) notified.resolve();
    if (e.ev.kind === 'turn.end') ended.resolve();
  });
  if ((await c.request('session.attach', { id })).info.state !== 'idle') await idle.promise;
  const enter = (flow = 'worker', vars: Record<string, string> = {}) => c.request('session.flowEnter', { id, flow, vars });
  const land = () => c.request('session.flowNext', { id, flow: 'worker', exit: 'land', args: { summary: 'ok' } });
  const send = (text: string) => c.request('session.send', { id, text });
  const log = () => EventLog.open(path.join(dir, 'sessions'), id)!;
  return { h, c, id, events, enter, land, send, log, notified: notified.promise, ended: ended.promise };
}

// 웹의 TCP 연결과 카드의 서비스 웹 소켓이 같은 세션을 본다.
async function screens(t: TestContext, { h, id }: Awaited<ReturnType<typeof open>>) {
  const server = net.createServer(), host = '127.0.0.1', webSock = path.join(root, id);
  server.listen(0, host);
  await once(server, 'listening');
  t.after(() => { server.close(); });
  const port = (server.address() as AddressInfo).port;
  const serve = await serveSession({ dir, cwd: root, attach: { id, sock: h.sock, url: null }, webSock,
    feed: { host, port, onConn: cb => { server.on('connection', cb); } } });
  t.after(() => serve.close());
  return Promise.all([`ws://${host}:${port}/ws`, `ws+unix://${webSock}:/ws`].map(async url => {
    const ws = new WebSocket(url);
    const seen: string[] = [];
    const done = once(ws, 'close');
    await once(ws, 'open');
    ws.on('message', data => {
      const m = JSON.parse(data.toString());
      if (m.event === 'session.closed') seen.push(m.params.reason);
      if (m.event !== 'session.event') return;
      const e = m.params.ev;
      if (e.kind === 'error') seen.push(e.message);
      if (e.kind === 'text.delta') seen.push(e.text);
      if (e.kind === 'turn.end') seen.push(e.kind);
    });
    ws.send(JSON.stringify({ id: 1, method: 'session.attach', params: { id } }));
    assert.equal(JSON.parse((await once(ws, 'message'))[0].toString()).result.info.id, id);
    return { done, seen };
  }));
}

for (const role of ['worker', 'leader']) test(`${role} land 뒤 작업 폴더가 없어도 마지막 답변과 turn.end가 웹과 카드에 도착한 뒤 닫힌다`, async t => {
  const repo = path.join(root, role);
  fs.mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'commit', '--allow-empty', '-qm', 'base');
  const wt = createWorktree(repo, 'feature', undefined);
  fs.writeFileSync(path.join(wt.path, 'result'), role);
  git(wt.path, 'add', 'result');
  git(wt.path, 'commit', '-qm', 'work');
  const parent = await open(t, { cwd: repo });
  const cmd = `slcode flow next ${role}:land '{"summary":"done","message":"merged"}' > "${root}/${role}.out" || exit 1
    sleep 1.2
    echo '마지막 문장입니다.'`;
  const s = await open(t, { cwd: wt.path, worktree: wt, team, parent: { id: parent.id, kind: 'child' }, env: { FAKE_CODEX_FLOW_CMD: cmd } });
  const clients = await screens(t, s);
  await s.enter(role, { wt: 'true', parent: parent.id });
  await s.send('take an exit');
  await s.notified;
  assert.equal(fs.existsSync(wt.path), false);
  await s.send('다음 입력');
  await s.c.request('session.deliver', { id: s.id, mail: { from: parent.id, to: s.id, kind: 'message', body: 'queued' } });
  await Promise.all([s.c.done, parent.ended, ...clients.map(c => c.done)]);
  const answer = '마지막 문장입니다.\n';
  for (const c of clients) assert.deepEqual(c.seen, [notice, answer, 'turn.end', 'closed by client']);
  assert.match(fs.readFileSync(path.join(root, role + '.out'), 'utf8'), /Give the user your final answer now/);
  const log = s.log();
  assert.ok(log.meta.closedAt && log.meta.worktree?.removedAt);
  const timeline = log.all.filter(e => ['error', 'turn.start', 'text.delta', 'turn.end', 'session.exit'].includes(e.ev.kind));
  assert.deepEqual(timeline.map(e => e.ev.kind), ['turn.start', 'error', 'text.delta', 'turn.end', 'session.exit']);
  assert.ok(timeline[2].at - timeline[1].at > 1000);
  const [, announced, text, end, exit] = timeline.map(e => e.ev);
  assert.ok(announced.kind === 'error' && announced.message === notice);
  assert.ok(text.kind === 'text.delta' && text.text === answer);
  assert.ok(end.kind === 'turn.end' && end.ok);
  assert.ok(exit.kind === 'session.exit' && exit.reason === 'closed by client');
  assert.equal(fs.readFileSync(path.join(log.dir, 'draft'), 'utf8'), '다음 입력');
  assert.equal(fs.existsSync(s.h.sock), false);
  const reports = parent.events.map(e => e.ev).filter(e => e.kind === 'turn.start');
  assert.equal(reports.length, 1);
  assert.match(reports[0].text, /landed: done\n<\/slcode-message>/);
  assert.equal(git(repo, 'branch', '--list', 'feature'), '');
  assert.equal(git(repo, 'log', '-1', '--format=%P').split(' ').length, role === 'worker' ? 1 : 2);
  assert.equal(fs.readFileSync(path.join(repo, 'result'), 'utf8'), role);
});

test('답변 자동 보고와 endWithAnswer를 켠 팀원은 마지막 답변을 부모에게 보낸 뒤 answered로 닫는다', async t => {
  const parent = await open(t);
  const s = await open(t, {
    team: { ...team, outputToLeader: true, endWithAnswer: true }, parent: { id: parent.id, kind: 'child' },
    env: { FAKE_CODEX_FLOW_CMD: 'slcode flow next worker:land \'{"summary":"done"}\' > /dev/null && echo final' },
  });
  await s.enter();
  await s.send('take an exit');
  await Promise.all([s.c.done, parent.ended]);
  const reports = parent.events.map(e => e.ev).filter(e => e.kind === 'turn.start');
  assert.equal(reports.length, 1);
  assert.match(reports[0].text, /kind="result".*\nfinal\n<\/slcode-message>/);
  assert.ok(s.events.some(e => e.ev.kind === 'session.exit' && e.ev.reason === 'answered'));
});

test('진행 중인 턴이 없으면 land 결과를 돌려주고 새 턴 없이 닫는다', async t => {
  const s = await open(t, { team });
  await s.enter();
  assert.match(flowText(await s.land()), /final answer/);
  await s.c.done;
  assert.deepEqual(s.events.filter(e => e.ev.kind !== 'session.state' && e.ev.kind !== 'session.ready').map(e => e.ev.kind), ['error', 'session.exit']);
});

test('land 뒤 턴 실패와 중단도 한 번만 종료하고, 벤더에 대기하던 메일은 다음 턴을 열지 않는다', async t => {
  for (const interrupt of [false, true]) {
    const s = await open(t, { team, env: { FAKE_CODEX_FLOW_CMD: 'slcode flow next worker:land \'{"summary":"ok"}\'; exit 1', FAKE_CODEX_WEB_WAIT: path.join(root, 'hold') } });
    await s.enter();
    await s.send(interrupt ? 'web-search' : 'take an exit');
    if (interrupt) {
      await s.c.request('session.send', { id: s.id, text: 'queued', origin: 'mail' });
      await s.land();
      await s.c.request('session.interrupt', { id: s.id });
    }
    await s.c.done;
    const events = s.events.map(e => e.ev);
    assert.equal(events.filter(e => e.kind === 'turn.start').length, 1);
    const ends = events.filter(e => e.kind === 'turn.end');
    assert.equal(ends.length, 1);
    assert.equal(ends[0].ok, false);
    assert.equal(ends[0].interrupted, interrupt);
    assert.equal(events.filter(e => e.kind === 'session.exit').length, 1);
  }
});

test('부모 보고 실패·권한 없음·동명 사용자 flow는 예고도 종료도 하지 않는다', async t => {
  for (const kind of ['failed', 'noSelfEnd', 'user', 'local']) {
    const cwd = fs.mkdtempSync(path.join(root, 'cwd-'));
    if (kind === 'local') {
      const d = path.join(cwd, '.slcode/flows/worker');
      fs.mkdirSync(d, { recursive: true });
      fs.copyFileSync(path.join(pkg, 'builtin/orchestrate/main/flows/worker/FLOW.yaml'), path.join(d, 'FLOW.yaml'));
    }
    const s = await open(t, { cwd, team: kind === 'user' ? undefined : { ...team, selfEnd: kind !== 'noSelfEnd' } });
    await s.enter('worker', kind === 'failed' ? { parent: 'missing' } : {});
    const result = await s.land();
    if (kind === 'failed') {
      assert.match(flowText(result), /no session missing/);
      await s.send('no-call');
    }
    await s.ended;
    assert.equal((await s.c.request('session.flowStatus', { id: s.id })).view?.node, kind === 'failed' ? 'work' : 'end');
    assert.ok(!s.events.some(e => e.ev.kind === 'error' && e.ev.message === notice));
    assert.ok(!s.c.closed);
  }
});
