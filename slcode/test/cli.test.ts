// CLI 동사 (ticket slcode-verbs) — 실제 cli.ts 를 자식 프로세스로 띄운다. 꺼진 세션은 로그를 지어내고, 살아 있는 세션은 new 로 하나 띄운다 (프롬프트는 안 보낸다).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { EventLog, type SessionMeta } from '../src/eventLog.ts';
import { TEAM_PRESETS } from '../src/protocol.ts';
import { corePaths } from '../src/paths.ts';

const CLI = path.resolve(import.meta.dirname, '..', 'src', 'cli.ts');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
type Out = { code: number; stdout: string; stderr: string };
const TSX = import.meta.resolve('tsx'); // 자식의 cwd 를 바꿔도 tsx 를 찾게
function run(dir: string, args: string[], env: NodeJS.ProcessEnv = {}, cwd?: string): Promise<Out> {
  return new Promise((resolve) => execFile(process.execPath, ['--import', TSX, CLI, ...args], { cwd, env: { ...process.env, SLCODE_DIR: dir, SLCODE_GRACE_SECS: '1', SLCODE_SESSION_ID: undefined, SUPERLITE_SOCK: undefined, ...env } }, (e, stdout, stderr) => resolve({ code: (e as { code?: number } | null)?.code ?? 0, stdout, stderr })));
}
function start(dir: string, args: string[], env: NodeJS.ProcessEnv = {}): { child: ChildProcess; out: Promise<string>; line: (n: number) => Promise<string>; err: string[]; exit: Promise<number | null> } {
  const child = spawn(process.execPath, ['--import', 'tsx', CLI, ...args], { env: { ...process.env, SLCODE_DIR: dir, SLCODE_GRACE_SECS: '1', SLCODE_SESSION_ID: undefined, SUPERLITE_SOCK: undefined, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
  const err: string[] = [];
  child.stderr!.setEncoding('utf8'); child.stderr!.on('data', (d: string) => err.push(d));
  const lines: string[] = []; let buf = '';
  child.stdout!.setEncoding('utf8'); child.stdout!.on('data', (d: string) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { lines.push(buf.slice(0, i)); buf = buf.slice(i + 1); } });
  const line = async (n: number) => { const t0 = Date.now(); while (lines.length <= n && Date.now() - t0 < 60000) await sleep(50); if (lines.length <= n) throw new Error(`no stdout line ${n}`); return lines[n]; };
  const exit = new Promise<number | null>((resolve) => child.on('exit', (c) => resolve(c)));
  return { child, get out() { return line(0); }, line, err, exit }; // out 은 게으르게 — stdout 이 없는 자식에서 거부가 남지 않게
}
const tmp = (p: string) => fs.mkdtempSync(path.join(os.tmpdir(), p));

/** 꺼진 세션 하나를 지어낸다 — 두 턴(둘째는 승인 포함) */
function fakeStored(dir: string, id: string, title: string | null, cwd = '/x') {
  const log = EventLog.create(corePaths(dir).sessionsDir, { id, vendor: 'claude', cwd, title, vendorSessionId: null, createdAt: 1, updatedAt: 9, permissionMode: 'acceptEdits', raw: false, model: 'm-1' });
  let seq = 0; const put = (ev: any) => log.append({ seq: ++seq, at: seq, ev });
  put({ kind: 'turn.start', text: 'first q', origin: null }); put({ kind: 'text.delta', text: 'first answer' }); put({ kind: 'turn.end', ok: true, error: null, interrupted: false, costUsd: 0.5, durationMs: 1, usage: null });
  put({ kind: 'turn.start', text: 'second q', origin: null }); put({ kind: 'approval.requested', requestId: 'rq1', toolUseId: null, name: 'Bash', input: { command: 'ls' }, suggestions: [] }); put({ kind: 'approval.resolved', requestId: 'rq1', decision: 'allow' });
  put({ kind: 'text.delta', text: 'second answer' }); put({ kind: 'turn.end', ok: true, error: null, interrupted: false, costUsd: 0.75, durationMs: 1, usage: null }); // 누계 꼴
  log.close();
}

test('--help 는 도움말(종료 0); 모르는 동사·없는 폴더·옛 동사는 오류', async () => {
  const dir = tmp('slcode-cli-');
  const h = await run(dir, ['--help']);
  assert.equal(h.code, 0); assert.match(h.stdout, /^usage: slcode \[옵션\] \| slcode <동사>/); assert.match(h.stdout, /respond <s> <req> allow\|deny/);
  // 셸 파이프로 받아도 끝까지 — execFile 의 소켓 쌍과 달리 파이프에서는 바로 exit 하면 8KB 에서 잘렸다 (agent-toolkit-verify 9번)
  const piped = await new Promise<string>((r) => execFile('sh', ['-c', '"$0" --import "$1" "$2" --help | cat', process.execPath, TSX, CLI], { env: { ...process.env, SLCODE_DIR: dir } }, (_e, out) => r(out)));
  assert.equal(piped, h.stdout); assert.match(piped, /profile list/);
  assert.equal((await run(dir, ['bogus'])).code, 2);
  assert.equal((await run(dir, ['send', 'x', 'hi'])).code, 2, '옛 동사에 폴백 별칭 없음');
  assert.equal((await run(dir, ['shutdown'])).code, 2);
  assert.equal((await run(dir, ['post'])).code, 2, 'post 단독은 안 된다');
  const nf = await run(dir, ['new', '/nonexistent/folder']);
  assert.equal(nf.code, 2); assert.match(nf.stderr, /not a folder/);
  assert.equal((await run(dir, ['status', 'nope'])).code, 1);
  const c = await run(dir, ['check']); assert.equal(c.code, 2); assert.match(c.stderr, /inside a slcode session/);
  assert.equal((await run(dir, ['attach', 'x'])).code, 2, 'attach 동사는 없다'); assert.doesNotMatch(h.stdout, /attach/);
});

test('꺼진 세션: status·pending·last --turn·log --tail 은 로그 파일에서, --json 은 같은 내용; respond 는 대기 목록과 함께 거절; 제목으로도 지목', async () => {
  const dir = tmp('slcode-cli-');
  fakeStored(dir, 'aaaa1111', 'alpha');
  const st = await run(dir, ['status', 'alpha']);
  assert.equal(st.code, 0, st.stderr);
  assert.match(st.stdout, /^id        aaaa1111 \(alpha\)\n/); assert.match(st.stdout, /state     exited  \(not live — slcode resume aaaa1111\)/);
  assert.match(st.stdout, /model     m-1\n/); assert.match(st.stdout, /mode      acceptEdits/); assert.match(st.stdout, /turns     2  cost \$0\.7500/); assert.match(st.stdout, /pending   0/);
  const sj = JSON.parse((await run(dir, ['status', 'aaaa1111', '--json'])).stdout);
  assert.equal(sj.live, false); assert.equal(sj.turns, 2); assert.equal(sj.costUsd, 0.75); assert.equal(sj.pending, 0); assert.equal(sj.model, 'm-1');
  const pd = await run(dir, ['pending', 'alpha']); assert.match(pd.stdout, /nothing pending — exited, not live/);
  assert.deepEqual(JSON.parse((await run(dir, ['pending', 'alpha', '--json'])).stdout), []);
  // last: 기본 마지막 턴, --turn N 은 N 턴 전
  const l0 = await run(dir, ['last', 'alpha']);
  assert.match(l0.stdout, /› second q\n/); assert.match(l0.stdout, /second answer/); assert.doesNotMatch(l0.stdout, /first/); assert.match(l0.stdout, /\? approval rq1 Bash/);
  const l1 = await run(dir, ['last', 'alpha', '--turn', '1']);
  assert.match(l1.stdout, /› first q\n/); assert.doesNotMatch(l1.stdout, /second/);
  const lj = JSON.parse((await run(dir, ['last', 'alpha', '--json'])).stdout);
  assert.deepEqual(lj.map((e: any) => e.seq), [4, 5, 6, 7, 8]);
  const l9 = await run(dir, ['last', 'alpha', '--turn', '5']); assert.equal(l9.code, 1); assert.match(l9.stderr, /no such turn \(2 turns\)/);
  // log: 전부 / --since / --tail / --json 은 원문 한 줄씩
  const lg = await run(dir, ['log', 'alpha']); assert.match(lg.stdout, /› first q[\s\S]*› second q/);
  const lgj = (await run(dir, ['log', 'alpha', '--json'])).stdout.trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(lgj.length, 8); assert.equal(lgj[0].ev.kind, 'turn.start');
  assert.deepEqual((await run(dir, ['log', 'alpha', '--since', '6', '--json'])).stdout.trim().split('\n').map((l) => JSON.parse(l).seq), [7, 8]);
  assert.deepEqual((await run(dir, ['log', 'alpha', '--tail', '2', '--json'])).stdout.trim().split('\n').map((l) => JSON.parse(l).seq), [7, 8]);
  // respond: 열려 있지 않은 id
  const rs = await run(dir, ['respond', 'alpha', 'rq1', 'allow']); assert.equal(rs.code, 1); assert.match(rs.stderr, /request rq1 is not open in aaaa1111 — nothing pending/);
  // 제목이 겹치면 후보를 나열하고 실패
  fakeStored(dir, 'bbbb2222', 'alpha', '/y');
  const amb = await run(dir, ['status', 'alpha']); assert.equal(amb.code, 2); assert.match(amb.stderr, /ambiguous title "alpha": aaaa1111 \(\/x\), bbbb2222 \(\/y\)/);
  assert.equal((await run(dir, ['status', 'bbbb2222'])).code, 0, 'id 로는 된다');
  // list 는 live 만(우체국 없음 = 전부 꺼짐) / --all
  assert.deepEqual(JSON.parse((await run(dir, ['list', '--json'])).stdout), []);
  assert.deepEqual(JSON.parse((await run(dir, ['list', '--all', '--json'])).stdout).map((r: any) => r.id), ['aaaa1111', 'bbbb2222']);
  // rename 은 꺼진 세션도 meta 만
  assert.deepEqual(JSON.parse((await run(dir, ['rename', 'bbbb2222', 'beta'])).stdout), { ok: true, stored: true });
  assert.equal((await run(dir, ['status', 'alpha'])).code, 0, '이제 유일하다');
});

test('list 평문: id·벤더·상태·제목(없으면 -)·폴더, 팀원은 leader <id>, 세션 안이면 자기 줄 끝에 <- you — --json 은 행 배열 (ticket slcode-list-self-unclear)', async () => {
  const dir = tmp('slcode-cli-');
  assert.equal((await run(dir, ['list'])).stdout, '(no live sessions)\n');
  assert.equal((await run(dir, ['list', '--all'])).stdout, '(no sessions)\n');
  const sd = corePaths(dir).sessionsDir;
  const make = (id: string, title: string | null, updatedAt: number, extra = {}) => EventLog.create(sd, { id, vendor: 'claude', cwd: '/work/proj', title, vendorSessionId: null, createdAt: 1, updatedAt, permissionMode: 'auto', raw: false, ...extra }).close();
  make('aaaa1111', 'orchestrator', 1);
  make('bbbb2222', null, 2, { vendor: 'codex' });
  make('cccc3333', 'worker-1', 3, { parent: { id: 'aaaa1111', kind: 'child' } });
  make('dddd4444', 'copy', 4, { parent: { id: 'aaaa1111', kind: 'fork', seq: 1 } });
  const lines = (await run(dir, ['list', '--all'], { SLCODE_SESSION_ID: 'cccc3333' })).stdout.split('\n');
  assert.deepEqual(lines, [
    'aaaa1111  claude  closed  orchestrator  /work/proj',
    'bbbb2222  codex   closed  -             /work/proj',
    'cccc3333  claude  closed  worker-1      /work/proj  leader aaaa1111  <- you',
    'dddd4444  claude  closed  copy          /work/proj',
    '',
  ]);
  assert.doesNotMatch((await run(dir, ['list', '--all'])).stdout, /<- you/, '세션 밖이면 자기 표시가 없다');
  const rows = JSON.parse((await run(dir, ['list', '--all', '--json'], { SLCODE_SESSION_ID: 'cccc3333' })).stdout);
  assert.deepEqual(rows.map((r: any) => [r.id, r.me ?? false]), [['aaaa1111', false], ['bbbb2222', false], ['cccc3333', true], ['dddd4444', false]]);
});

test('list --json 의 exit: 꺼진 세션의 마지막 종료 사유 — 일부러 닫았으면 closed by client, 그 뒤 다시 띄웠다 종료 기록 없이 죽었으면 null (ticket slcode-flow-superlite-robustness)', async () => {
  const dir = tmp('slcode-cli-');
  const mk = (id: string, tail: any[]) => {
    fakeStored(dir, id, id);
    const log = EventLog.open(corePaths(dir).sessionsDir, id)!;
    let seq = 100; for (const ev of tail) log.append({ seq: ++seq, at: seq, ev });
    log.close();
  };
  mk('aaaa1111', [{ kind: 'session.exit', reason: 'closed by client' }, { kind: 'session.state', state: 'exited' }]);
  mk('bbbb2222', [{ kind: 'session.exit', reason: 'closed by client' }, { kind: 'session.state', state: 'exited' }, { kind: 'session.state', state: 'idle' }, { kind: 'session.opened', source: 'resume' }]);
  mk('cccc3333', [{ kind: 'session.exit', reason: 'signal' }]);
  fakeStored(dir, 'dddd4444', 'dddd4444');
  const rows = JSON.parse((await run(dir, ['list', '--all', '--json'])).stdout);
  assert.deepEqual(Object.fromEntries(rows.map((r: any) => [r.id, r.exit])), { aaaa1111: 'closed by client', bbbb2222: null, cccc3333: 'signal', dddd4444: null });
});

test('mail: 켜진 세션에만 — 꺼진 세션은 없는 이름과 같은 no session(exit 1); from·via 는 자동, --re 는 답장; post·inbox 동사는 없다', async (t) => {
  const dir = tmp('slcode-cli-');
  fakeStored(dir, 'aaaa1111', 'alpha');
  for (const to of ['alpha', 'aaaa1111', 'nobody']) {
    const r = await run(dir, ['mail', to, 'hello']);
    assert.equal(r.code, 1); assert.match(r.stderr, new RegExp(`no session ${to}`));
  }
  assert.equal((await run(dir, ['post', 'status'])).code, 2, 'post 동사는 없다');
  assert.equal((await run(dir, ['inbox', 'alpha'])).code, 2, 'inbox 동사는 없다');
  // 켜진 세션(가짜 codex)으로 보내면 턴 본문의 머리표에 from·via 가 실린다
  process.env.SLCODE_CODEX_BIN = `${process.execPath} ${path.resolve(import.meta.dirname, 'fixtures', 'fake-codex.mjs')}`;
  t.after(() => { delete process.env.SLCODE_CODEX_BIN; });
  const live = start(dir, ['new', tmp('slcode-work-'), '--no-web', '--vendor', 'codex', '--title', 'beta', '--model', 'gpt-x']);
  t.after(() => { if (live.child.exitCode === null) live.child.kill('SIGTERM'); });
  await live.out;
  assert.equal(EventLog.list(corePaths(dir).sessionsDir).find((m) => m.title === 'beta')?.model, 'gpt-x', '--model 은 새 세션의 meta.model');
  const out = await run(dir, ['mail', 'beta', 'hi', 'there']);
  assert.equal(out.code, 0, out.stderr);
  const sent = JSON.parse(out.stdout);
  assert.deepEqual(Object.keys(sent).sort(), ['id', 'to']);
  // 바쁜 동안 보내는 세 통은 --lazy — idle 에 한 턴으로 묶인다 (기본 fast 는 바로 넣는다, ticket slcode-team-agent)
  await run(dir, ['mail', 'beta', 'as', 'orch', '--from', 'orchestrator', '--lazy'], { SLCODE_SESSION_ID: 'aaaa1111' });
  await run(dir, ['mail', 'beta', 'mine', '--lazy'], { SLCODE_SESSION_ID: 'aaaa1111' });
  await run(dir, ['mail', 'beta', 'answer', '--re', 'q1', '--from', 'aaaa1111', '--lazy']);
  await sleep(300);
  // 첫 메시지 턴은 승인 대기(가짜 codex) — 허락하면 그 사이 온 세 통이 다음 턴 하나로 들어간다
  for (const r of JSON.parse((await run(dir, ['pending', 'beta', '--json'])).stdout)) await run(dir, ['respond', 'beta', r.requestId, 'allow']);
  await sleep(500);
  const log = (await run(dir, ['log', 'beta', '--json'])).stdout.trim().split('\n').map((l) => JSON.parse(l));
  const text = log.filter((e: any) => e.ev.kind === 'turn.start').map((e: any) => e.ev.text).join('\n\n');
  const heads = [...text.matchAll(/<slcode-message ([^>]*)>\n([^\n]*)/g)].map((m) => [m[1].replace(/^id="[^"]+" | at="[^"]+"/g, ''), m[2]]);
  assert.deepEqual(heads, [
    ['from="unknown" kind="message" via="outside"', 'hi there'],
    ['from="orchestrator" kind="message" via="aaaa1111"', 'as orch'],
    ['from="aaaa1111" name="alpha" kind="message"', 'mine'],
    ['from="aaaa1111" name="alpha" kind="reply" via="outside" re="q1"', 'answer'],
  ]);
  assert.match(text, new RegExp(`^<slcode-message id="${sent.id}"`));
  assert.equal(log.filter((e: any) => e.ev.kind === 'turn.start').length, 2, '바쁜 동안 온 세 통은 한 턴');
});

test('살아 있는 세션: new 는 동사 이름 폴더도 폴더로, resume 은 웹 주소(--no-web 이면 안내), status 는 live, 닫은 뒤 resume 은 다시 띄운다', async (t) => {
  const dir = tmp('slcode-cli-');
  const work = path.join(tmp('slcode-work-'), 'list'); fs.mkdirSync(work); // 동사와 같은 이름의 폴더
  const a = start(dir, ['new', work, '--no-web', '--title', 'live1']);
  t.after(() => { if (a.child.exitCode === null) a.child.kill('SIGINT'); });
  const sock = await a.out;
  assert.ok(sock.endsWith('/sock'), sock);
  const [meta] = EventLog.list(corePaths(dir).sessionsDir);
  assert.equal(meta.cwd, work); assert.equal(meta.title, 'live1');
  await sleep(500);
  const st = JSON.parse((await run(dir, ['status', 'live1', '--json'])).stdout);
  assert.equal(st.live, true); assert.equal(st.id, meta.id); assert.equal(st.turns, 0);
  assert.deepEqual(JSON.parse((await run(dir, ['list', '--json'])).stdout).map((r: any) => [r.id, r.live]), [[meta.id, true]]);
  assert.match((await run(dir, ['list'], { SLCODE_SESSION_ID: meta.id })).stdout, new RegExp(`^${meta.id}  claude  \\S+ +live1  ${work}  <- you\n$`), '살아 있는 세션은 상태 칸에 지금 상태');
  const rs = await run(dir, ['respond', meta.id, 'zzz', 'deny']); assert.equal(rs.code, 1); assert.match(rs.stderr, /not open .* nothing pending/);
  const bad = await run(dir, ['respond', meta.id, 'zzz', 'maybe']); assert.equal(bad.code, 2, 'allow|deny 외는 usage');
  // resume 이 살아 있는 세션이면 웹 주소를 찍고 끝난다 — --no-web 세션은 웹이 없다는 안내 한 줄
  const rl = await run(dir, ['resume', 'live1']);
  assert.equal(rl.code, 1); assert.equal(rl.stdout, ''); assert.match(rl.stderr, new RegExp(`session ${meta.id} is live but has no web address`));
  // resume --stdio 가 살아 있는 세션이면 프록시 — hello 뒤 프레임 중계 (superlite 카드가 떠 있는 세션에 붙는 길)
  const px = start(dir, ['resume', meta.id, '--stdio']);
  const hello = JSON.parse(await px.out);
  assert.equal(hello.id, meta.id); assert.equal(hello.url, null, '--no-web 세션은 url 없음');
  px.child.stdin!.write(JSON.stringify({ id: 3, method: 'server.info', params: {} }) + '\n');
  const pr = JSON.parse(await px.line(1)); assert.equal(pr.id, 3); assert.equal(pr.result.session, meta.id);
  px.child.stdin!.end(); assert.equal(await px.exit, 0);
  // 닫기
  a.child.kill('SIGINT');
  assert.equal(await a.exit, 0);
  assert.match(a.err.join(''), new RegExp(`To continue: slcode resume ${meta.id}`));
  assert.deepEqual(JSON.parse((await run(dir, ['list', '--json'])).stdout), [], '닫힌 세션은 list 에서 빠진다');
  const closedAt = EventLog.open(corePaths(dir).sessionsDir, meta.id)!.meta.closedAt;
  assert.ok(closedAt && Date.now() - closedAt < 10000, '닫힌 시각을 남긴다');
  assert.equal(JSON.parse((await run(dir, ['list', '--all', '--json'])).stdout)[0].closedAt, closedAt);
  // 꺼진 세션의 resume 은 다시 띄운다
  const b = start(dir, ['resume', meta.id, '--no-web']);
  assert.equal(await b.out, sock);
  b.child.kill('SIGINT'); assert.equal(await b.exit, 0);
});

test('--stdio: 첫 줄은 hello JSON, 그 뒤 stdin 의 JSON 줄은 요청·stdout 은 응답 (UDS 와 같은 프레임)', async (t) => {
  const dir = tmp('slcode-cli-');
  const work = tmp('slcode-work-');
  const a = start(dir, ['new', work, '--no-web', '--stdio', '--title', 'stdio1']);
  t.after(() => { if (a.child.exitCode === null) a.child.kill('SIGINT'); });
  const hello = JSON.parse(await a.out);
  assert.equal(hello.url, null); assert.ok(hello.sock.endsWith('/sock')); assert.equal(typeof hello.id, 'string');
  // 두 번째 줄부터는 프레임 — server.info 요청에 응답이 온다
  a.child.stdin!.write('not json\n'); // 버린다
  a.child.stdin!.write(JSON.stringify({ id: 7, method: 'server.info', params: {} }) + '\n');
  const r = JSON.parse(await a.line(1));
  assert.equal(r.id, 7); assert.equal(r.result.session, hello.id); assert.equal(r.result.cwd, work);
  // stdin 이 닫혀도 세션은 산다 (UDS 클라이언트가 끊긴 것과 같다)
  a.child.stdin!.end();
  await sleep(500);
  assert.equal(a.child.exitCode, null);
  assert.equal(JSON.parse((await run(dir, ['status', 'stdio1', '--json'])).stdout).live, true);
  a.child.kill('SIGINT');
  assert.equal(await a.exit, 0);
});

test('SLCODE_ISOLATE=1 이면 --stdio 가 물려받은 SUPERLITE_SERVICE_WEB 을 열지 않는다 — 그 주소의 소켓(띄운 slcode 세션의 카드 웹)을 unlink 하고 가로채지 않는다 (ticket slcode-isolate-service-web)', async (t) => {
  const net = await import('node:net');
  const dir = tmp('slcode-cli-');
  const svc = path.join(dir, 'svc.sock');
  const fake = net.createServer((c) => c.end('fake'));
  await new Promise<void>((r) => fake.listen(svc, r));
  t.after(() => fake.close());
  /** svc 에 HTTP 요청을 보내 받은 첫 응답 — 가짜는 'fake', slcode 서비스 웹이면 HTTP 응답 */
  const reach = () => new Promise<string>((resolve, reject) => {
    const c = net.connect(svc, () => c.write('GET / HTTP/1.0\r\n\r\n'));
    let b = ''; c.setEncoding('utf8'); c.on('data', (d: string) => (b += d)); c.on('end', () => resolve(b)); c.on('error', reject);
  });
  const env = { SUPERLITE_SERVICE_WEB: svc }; // SLCODE_ISOLATE=1 은 test-env 가 켠다
  const a = start(dir, ['new', tmp('slcode-work-'), '--no-web', '--stdio'], env); // 꺼진 세션을 띄우는 길 (serve)
  t.after(() => { if (a.child.exitCode === null) a.child.kill('SIGINT'); });
  const { id } = JSON.parse(await a.out);
  const px = start(dir, ['resume', id, '--stdio'], env); // 살아 있는 세션에 붙는 길 (attachStdio)
  await px.out;
  assert.equal(await reach(), 'fake');
  px.child.stdin!.end(); assert.equal(await px.exit, 0);
  assert.equal(await reach(), 'fake', '끝날 때도 그 주소를 지우지 않는다');
  // 격리하지 않으면 지금처럼 그 주소에 서비스 웹을 연다 (superlite 데몬이 띄운 카드 서비스)
  const own = start(dir, ['resume', id, '--stdio'], { ...env, SLCODE_ISOLATE: '0' });
  await own.out;
  assert.match(await reach(), /^HTTP\/1\.1 200/);
  own.child.stdin!.end(); assert.equal(await own.exit, 0);
});

test('resume·continue (superlite 밖): 살아 있는 세션은 웹 주소, continue 는 살아 있는 세션·서브에이전트를 빼고 최근 꺼진 세션, id 없는 resume 은 꺼진 순서 목록(서브에이전트를 빼고 팀원·fork 는 남긴다)', async (t) => {
  const dir = tmp('slcode-cli-');
  const work = fs.realpathSync(tmp('slcode-work-'));
  fakeStored(dir, 'aaaa0001', 'alpha', work); EventLog.open(corePaths(dir).sessionsDir, 'aaaa0001')!.updateMeta({ closedAt: 300 });
  fakeStored(dir, 'bbbb0002', null, work); // 옛 세션 — closedAt 없이 updatedAt 9
  fakeStored(dir, 'cccc0003', 'other', '/elsewhere');
  // 리더와 함께 꺼지며 리더보다 늦게 꺼진 서브에이전트 — continue·목록 맨 위에 와 그것이 열렸다 (ticket session-exit-resume-new). 사용자가 대화하는 팀원(worker)·fork 는 남는다
  const stored = (id: string, title: string, meta: Partial<SessionMeta>) => { fakeStored(dir, id, title, work); EventLog.open(corePaths(dir).sessionsDir, id)!.updateMeta(meta); };
  stored('dddd0004', 'sub', { closedAt: 400, parent: { id: 'aaaa0001', kind: 'child' }, team: { ...TEAM_PRESETS.subagent } });
  stored('eeee0005', 'fork', { closedAt: 200, parent: { id: 'aaaa0001', kind: 'fork', seq: 3 } });
  stored('ffff0006', 'worker', { closedAt: 250, parent: { id: 'aaaa0001', kind: 'child' }, team: { ...TEAM_PRESETS.teammate } });
  const a = start(dir, ['new', work, '--title', 'web1']); // 가장 최근 세션이지만 살아 있다
  t.after(() => { if (a.child.exitCode === null) a.child.kill('SIGINT'); });
  const url = await a.out;
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/$/);
  const live = EventLog.list(corePaths(dir).sessionsDir).find((m) => m.title === 'web1')!;
  const r = await run(dir, ['resume', live.id]);
  assert.equal(r.code, 0, r.stderr); assert.equal(r.stdout.trim(), url, '살아 있는 세션의 웹 주소'); assert.match(r.stderr, /already live/);
  // id 없는 resume — 이 폴더의 꺼진 세션만, 꺼진 순서(최근 먼저)
  const ls = await run(dir, ['resume'], {}, work);
  assert.equal(ls.code, 0, ls.stderr);
  const rows = ls.stdout.trim().split('\n');
  assert.equal(rows.length, 4, ls.stdout); assert.match(rows[0], /^aaaa0001  \d{4}-\d\d-\d\d \d\d:\d\d  alpha$/); assert.match(rows[1], /^ffff0006  .*  worker$/); assert.match(rows[2], /^eeee0005  .*  fork$/); assert.match(rows[3], /^bbbb0002  .*  -$/);
  assert.deepEqual(JSON.parse((await run(dir, ['list', '--all', '--json'])).stdout).find((r: any) => r.id === 'dddd0004').team, TEAM_PRESETS.subagent, 'list 행에 team — 카드 목록이 서브에이전트를 뺀다');
  assert.match(ls.stderr, /resume one with: slcode resume <id>/);
  const none = await run(dir, ['resume'], {}, fs.realpathSync(tmp('slcode-work-')));
  assert.equal(none.code, 1); assert.match(none.stderr, /no closed session in /);
  assert.equal((await run(dir, ['resume', '--stdio'])).code, 2, 'resume --stdio 는 세션이 있어야 한다');
  // continue — 살아 있는 web1 과 더 늦게 꺼진 서브에이전트 dddd0004 를 빼고 최근 꺼진 aaaa0001
  const c = start(dir, ['continue', work, '--no-web']);
  assert.match(await c.out, /aaaa0001/);
  c.child.kill('SIGINT'); assert.equal(await c.exit, 0);
  a.child.kill('SIGINT'); assert.equal(await a.exit, 0);
});

test('close --force: 응답하는 세션은 정상 종료, 멈춘 세션(core 를 SIGSTOP)은 3초 뒤 core 를 kill 하고 closedAt 을 남긴다, 꺼진 세션은 exit 1', async (t) => {
  const dir = tmp('slcode-cli-');
  const work = tmp('slcode-work-');
  // 가짜 codex — 실제 claude CLI 는 부하에서 닫는 데 3초를 넘겨 '응답하는 세션' 도 kill 됐다 (ticket slcode-tests-flaky-under-load)
  const codex = { SLCODE_CODEX_BIN: `${process.execPath} ${path.join(import.meta.dirname, 'fixtures', 'fake-codex.mjs')}` };
  const a = start(dir, ['new', work, '--no-web', '--vendor', 'codex', '--title', 'force1'], codex);
  const b = start(dir, ['new', work, '--no-web', '--vendor', 'codex', '--title', 'force2'], codex);
  t.after(() => { for (const x of [a, b]) if (x.child.exitCode === null && x.child.signalCode === null) x.child.kill('SIGKILL'); });
  await a.out; await b.out; await sleep(500);
  const ok = await run(dir, ['close', 'force1', '--force']);
  assert.equal(ok.code, 0, ok.stderr); assert.deepEqual(JSON.parse(ok.stdout), { ok: true, killed: false });
  assert.equal(await a.exit, 0);
  // 세션은 core 가 쥔다 — 우체국이 아는 pid 가 core 다 (serve 와 다른 프로세스)
  const corePid = JSON.parse((await run(dir, ['list', '--json'])).stdout).find((r: any) => r.title === 'force2').pid;
  assert.ok(corePid && corePid !== b.child.pid, 'core 는 serve 와 다른 프로세스');
  t.after(() => { try { process.kill(corePid, 'SIGKILL'); } catch {} });
  process.kill(corePid, 'SIGSTOP'); // 소켓은 커널이 받아 주지만 응답이 없다
  const t0 = Date.now();
  const k = await run(dir, ['close', 'force2', '--force']);
  assert.equal(k.code, 0, k.stderr); assert.deepEqual(JSON.parse(k.stdout), { ok: true, killed: true });
  assert.ok(Date.now() - t0 >= 3000, '정상 종료를 3초 기다린 뒤');
  assert.equal(await b.exit, 0, 'core 가 끝나면 serve 도 끝난다');
  const m = EventLog.list(corePaths(dir).sessionsDir).find((x) => x.title === 'force2')!;
  assert.ok(m.closedAt && Date.now() - m.closedAt < 10000, 'kill 한 세션도 꺼진 시각을 남긴다');
  const off = await run(dir, ['close', 'force2', '--force']);
  assert.equal(off.code, 1); assert.match(off.stderr, /is not live/);
});

test('닫는 중에 온 두 번째 시그널은 같은 종료를 기다린다 — closedAt·session.exit 가 남는다 (superlite 서비스 중지는 SIGTERM 뒤 SIGHUP 이 한 번 더 온다)', async (t) => {
  // 종료가 느린 세션 — 진행 중인 codex 턴이 interrupt 에 답하지 않으면 slcode 는 2초 기다린다
  process.env.SLCODE_CODEX_BIN = `${process.execPath} ${path.resolve(import.meta.dirname, 'fixtures', 'fake-codex.mjs')}`;
  process.env.FAKE_CODEX_IGNORE_INTERRUPT = '1';
  t.after(() => { delete process.env.SLCODE_CODEX_BIN; delete process.env.FAKE_CODEX_IGNORE_INTERRUPT; });
  const dir = tmp('slcode-cli-');
  const a = start(dir, ['new', tmp('slcode-work-'), '--no-web', '--vendor', 'codex']);
  t.after(() => { if (a.child.exitCode === null && a.child.signalCode === null) a.child.kill('SIGKILL'); });
  await a.out;
  const [m] = EventLog.list(corePaths(dir).sessionsDir);
  assert.equal((await run(dir, ['prompt', m.id, 'hi'])).code, 0);
  await sleep(500); // 턴이 승인 대기로 열려 있다
  a.child.kill('SIGTERM'); await sleep(50); a.child.kill('SIGHUP');
  assert.equal(await a.exit, 0);
  const log = EventLog.open(corePaths(dir).sessionsDir, m.id)!;
  assert.ok(log.meta.closedAt, '꺼진 시각');
  assert.ok(log.all.some((e) => e.ev.kind === 'session.exit'), '종료 이벤트');
});

test('프로세스 그룹 SIGTERM 으로 닫힌 claude 세션은 종료만 남기고 오류(exit 143)를 남기지 않는다 — superlite 서비스 중지·터미널 Ctrl-C 의 꼴', async (t) => {
  const dir = tmp('slcode-cli-');
  const child = spawn(process.execPath, ['--import', 'tsx', CLI, 'new', tmp('slcode-work-'), '--no-web'], { detached: true, env: { ...process.env, SLCODE_DIR: dir, SLCODE_GRACE_SECS: '1', SLCODE_SESSION_ID: undefined, SUPERLITE_SOCK: undefined }, stdio: ['ignore', 'pipe', 'ignore'] });
  t.after(() => { try { process.kill(-child.pid!, 'SIGKILL'); } catch {} });
  const exit = new Promise<number | null>((resolve) => child.on('exit', (c) => resolve(c)));
  await new Promise((r) => child.stdout!.once('data', r));
  await sleep(3000); // claude 프로세스가 뜰 때까지 (프롬프트 없이도 뜬다)
  process.kill(-child.pid!, 'SIGTERM');
  assert.equal(await exit, 0);
  const [m] = EventLog.list(corePaths(dir).sessionsDir);
  const kinds = EventLog.open(corePaths(dir).sessionsDir, m.id)!.all.map((e) => e.ev.kind);
  assert.equal(kinds.filter((k) => k === 'session.exit').length, 1);
  assert.equal(kinds.filter((k) => k === 'error').length, 0);
});
