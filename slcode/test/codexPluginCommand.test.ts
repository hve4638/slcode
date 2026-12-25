// 실제 내장 플러그인과 이 빌드의 CLI 를 쓰고 Codex app-server 만 대역으로 둔다.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { addPlugin, agentPaths, setPlugin } from 'slcode-plugin/agentPlugins';
import { connectSession, PKG } from '../src/client.ts';
import { serveSession } from '../src/serve.ts';
import type { Broadcasts } from '../src/protocol.ts';

async function open(t: TestContext, setup?: (dir: string) => Promise<void>) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'slcode-cxcmd-'));
  const items = path.join(dir, 'input.json'), skills = path.join(dir, 'skills.json');
  fs.writeFileSync(skills, '[]');
  fs.writeFileSync(path.join(dir, 'slcode'), `#!/bin/sh\nexec "${process.execPath}" "${path.join(PKG, 'dist/cli.js')}" "$@"\n`, { mode: 0o755 });
  const saved = process.env;
  process.env = {
    ...saved, HOME: dir, CODEX_HOME: dir, SLCODE_DIR: dir, PATH: dir + path.delimiter + saved.PATH,
    SLCODE_CODEX_BIN: `${process.execPath} ${path.join(import.meta.dirname, 'fixtures/fake-codex.mjs')}`,
    SLCODE_BUILTIN_DIR: path.join(PKG, 'builtin'), FAKE_CODEX_ITEMS: items, FAKE_CODEX_SKILLS: skills,
  };
  t.after(() => { process.env = saved; });
  await setup?.(dir);
  const h = await serveSession({ dir, cwd: dir, vendor: 'codex', inspect: false, web: false });
  t.after(() => h.close('test'));
  const id = h.session.id, c = await connectSession(h.sock);
  t.after(() => c.close());
  const history = async () => (await c.request('session.attach', { id })).history.map((e) => e.ev);
  const commands = () => c.request('session.commands', { id });
  const send = (text: string) => c.request('session.send', { id, text });
  await history();
  const turn = async (text: string, origin?: string) => {
    const done = new Promise<void>((resolve) => {
      let ended = false;
      const off = c.onEvent((m) => {
        if (m.event !== 'session.event') return;
        const ev = (m.params as Broadcasts['session.event']).ev;
        if (ev.kind === 'approval.requested') void c.request('session.approve', { id, requestId: ev.requestId, decision: 'deny' });
        if (ev.kind === 'turn.end') ended = true;
        if (ended && ev.kind === 'session.state' && ev.state === 'idle') { off(); resolve(); }
      });
    });
    assert.equal((await c.request('session.send', { id, text, origin })).command, undefined);
    await done;
    return fs.existsSync(items) ? JSON.parse(fs.readFileSync(items, 'utf8')) : [];
  };
  return { c, id, dir, items, skills, history, commands, send, turn };
}

test('Codex 내장 /roleas 는 턴 없이 flow 를 시작한다. 다음 사용자 턴에만 진입 글을 붙이고 입력 기록에는 원문을 남긴다', { timeout: 60000 }, async (t) => {
  const { c, id, items, commands, send, turn, history } = await open(t);
  assert.ok((await commands()).some((cmd) => cmd.name === 'orchestrate:roleas' && cmd.kind === 'command' && cmd.complete));
  const comp = await c.request('session.completeCommand', { id, text: '/roleas or' });
  assert.equal(comp.command, 'orchestrate:roleas');
  assert.deepEqual(comp.items, [{ value: 'orchestrator' }]);
  assert.deepEqual((await send('/roleas orchestrator')).command, { plugin: 'orchestrate', name: 'roleas', outcome: 'ok', error: null });
  const { view } = await c.request('session.flowStatus', { id });
  assert.equal(view?.flow, 'orchestrator');
  assert.equal(view?.node, 'orchestrate');
  const events = await history();
  assert.deepEqual(events.filter((e) => e.kind === 'agent.hook'), [], '명령만 실은 worker 는 빈 훅 기록을 남기지 않는다');
  const run = events.find((e) => e.kind === 'agent.command' && e.phase === 'run');
  assert.ok(run?.kind === 'agent.command' && run.phase === 'run');
  assert.match(run.context[0], /^<slcode-flow-enter:orchestrator>\n\[orchestrate\] main\n/);
  const bad = (await send('/roleas bad')).command;
  assert.ok(bad && 'outcome' in bad && bad.outcome === 'error');
  assert.match(bad.error!, /role must be one of/);
  assert.ok(!(await history()).some((e) => e.kind === 'turn.start'));
  assert.ok(!fs.existsSync(items));
  await turn('/compact');
  assert.equal((await turn('mail', 'mail'))[0].text, 'mail');
  assert.equal((await turn('first'))[0].text, run.context[0] + '\n\nfirst');
  assert.equal((await turn('second'))[0].text, 'second');
  const log = await history();
  assert.deepEqual(log.flatMap((e) => e.kind === 'turn.start' ? [e.text] : []), ['/compact', 'mail', 'first', 'second']);
  assert.equal(log.filter((e) => e.kind === 'agent.command' && e.phase === 'attached').length, 1);
});

test('Codex 는 켠 part 의 명령만 다시 싣는다. 동명 skill 을 가리지 않고 Claude 훅은 실행하지 않는다', { timeout: 60000 }, async (t) => {
  const { c, id, dir, commands, send, turn, history, skills } = await open(t, async (dir) => {
    const src = path.join(dir, 'plugin');
    const put = (file: string, body: string) => {
      fs.mkdirSync(path.dirname(path.join(src, file)), { recursive: true });
      fs.writeFileSync(path.join(src, file), body);
    };
    put('slcode-plugin.json', JSON.stringify({ name: 'custom', parts: { base: {}, extra: { default: false } } }));
    put('base/skills/roleas/SKILL.md', '---\ndescription: role\n---\nskill');
    put('base/hooks/hooks.json', JSON.stringify({ hooks: [{ type: 'script', file: 'hook.ts' }] }));
    put('base/hook.ts', `import { slcode } from 'slcode/api'; slcode.on('SessionStart', (h) => h.message('unexpected')); slcode.run();`);
    put('extra/commands/stamp/COMMAND.ts', `import { slcode } from 'slcode/api';
      slcode.command({ description: slcode.vars.harness, complete: () => [slcode.vars.harness], run: cmd => cmd.context(slcode.vars.harness + ' ' + cmd.args) });`);
    await addPlugin(src, dir);
  });
  assert.ok(!(await commands()).some((x) => x.name === 'custom:stamp'));
  await setPlugin('custom', ['extra=on'], dir);
  await c.request('session.reloadPlugins', { id });
  const plugin = (await c.request('session.plugins', { id })).plugins.find((p) => p.name === 'custom')!;
  const file = path.join(agentPaths(dir).build, plugin.build, 'codex/skills/roleas/SKILL.md');
  fs.writeFileSync(skills, JSON.stringify([{ name: 'roleas', path: file, description: 'role', enabled: true }]));
  assert.equal((await commands()).find((x) => x.name === 'custom:stamp')?.description, 'codex');
  assert.equal((await c.request('session.completeCommand', { id, text: '/roleas or' })).command, null);
  assert.equal((await turn('/roleas worker'))[0].text, '/roleas worker', '겹친 짧은 이름은 명령으로 실행하지 않는다');
  assert.deepEqual((await c.request('session.completeCommand', { id, text: '/stamp ' })).items, [{ value: 'codex' }]);
  assert.deepEqual((await send('/custom:stamp value')).command, { plugin: 'custom', name: 'stamp', outcome: 'ok', error: null });
  const [body, skill] = await turn('/custom:roleas arg');
  assert.equal(body.text, 'codex value\n\n/custom:roleas arg');
  assert.deepEqual(skill, { type: 'skill', name: 'roleas', path: file });
  assert.ok(!(await history()).some((e) => e.kind === 'agent.hook' && e.phase === 'run'));
  await c.request('session.setConfig', { id, plugins: { custom: false, orchestrate: false }, later: true });
  await c.request('session.reloadPlugins', { id });
  assert.deepEqual((await commands()).map((x) => x.name), ['compact']);
  assert.equal((await turn('/roleas orchestrator'))[0].text, '/roleas orchestrator');
});

test('Codex 명령 worker 가 명령을 싣지 못하면 훅이 없어도 오류를 남긴다', { timeout: 60000 }, async (t) => {
  const { send, history } = await open(t, async (dir) => {
    const src = path.join(dir, 'broken');
    fs.mkdirSync(path.join(src, 'main/commands/broken'), { recursive: true });
    fs.writeFileSync(path.join(src, 'slcode-plugin.json'), JSON.stringify({ name: 'broken', parts: { main: {} } }));
    fs.writeFileSync(path.join(src, 'main/commands/broken/COMMAND.ts'), `import { slcode } from 'slcode/api';
      import { isMainThread } from 'node:worker_threads';
      if (!isMainThread) throw new Error('command load failed');
      slcode.command({ description: 'broken', run() {} });`);
    await addPlugin(src, dir);
  });
  const bad = (await send('/broken')).command;
  assert.ok(bad && 'outcome' in bad && bad.outcome === 'error');
  const ready = (await history()).find((e) => e.kind === 'agent.hook' && e.phase === 'ready' && e.plugin === 'broken');
  assert.ok(ready?.kind === 'agent.hook' && ready.phase === 'ready');
  assert.deepEqual(ready.callbacks, []);
  assert.match(ready.errors[0], /command load failed/);
});
