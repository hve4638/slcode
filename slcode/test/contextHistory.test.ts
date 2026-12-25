import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ContextHistory } from '../src/contextHistory.ts';
import { instructionBody, instructionText } from '../src/contextFiles.ts';

function setup(codex: boolean) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'slcode-history-'));
  const cwd = path.join(home, 'project/sub'), sessionDir = path.join(home, 'session'), codexHome = path.join(home, '.codex');
  const file = path.join(home, codex ? '.codex/sessions/2026/12/01/rollout-example-thread.jsonl' : '.claude/projects/example/thread.jsonl');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.mkdirSync(cwd, { recursive: true });
  fs.mkdirSync(path.join(home, 'project/.git'));
  const prepared = [{ kind: 'project' as const, path: path.join(home, 'project with spaces/AGENTS.md'), text: 'guide\n\nContents of /not/a/path (local):\n\nexample' }];
  const history = new ContextHistory({ codex, cwd, env: { HOME: home }, codexHome, sessionDir, prepared });
  return { home, cwd, file, prepared, sessionDir, history, codexHome };
}

test('Claude 지침 첨부는 경로와 출처, 합성 경로는 원본으로, 일반 대화와 도구 결과는 제외한다', async () => {
  const { cwd, file, prepared, sessionDir, history } = setup(false);
  const native = path.join(cwd, 'CLAUDE.md');
  fs.writeFileSync(native, '지금 파일');
  const attachment = (content: string) => JSON.stringify({ type: 'attachment', attachment: { type: 'instructions', files: [
    { path: native, content, type: 'Project' }, { path: path.join(sessionDir, 'context/CLAUDE.md'), content: instructionBody(prepared) },
  ] } });
  assert.deepEqual(await history.read('thread'), []);
  fs.writeFileSync(file, '{"type":"user","message":"instructions"}\n' + attachment('처음') + '\n' + attachment('수정').replace('Project', 'User'));
  assert.deepEqual(await history.read('thread'), [
    { path: native, source: 'project' }, { path: prepared[0].path, source: 'slcode' },
  ]);
  fs.appendFileSync(file, '\n');
  assert.equal((await history.read('thread'))[0].source, 'user');
  fs.writeFileSync(file, attachment('SDK').replace('Project', 'SDK').replace('guide', 'changed') + '\n');
  assert.deepEqual(await history.read('thread'), [{ path: native, source: 'other' }]);
  assert.deepEqual(await history.read('../thread'), []);
});

test('Codex는 user 역할의 지침 블록만 읽는다. 전체 본문이 맞아야 경로를 추정한다', async () => {
  const { cwd, file, prepared, history, codexHome, home } = setup(true);
  const row = (text: string, role = 'user') => JSON.stringify({ type: 'response_item', payload: { type: 'message', role, content: [{ type: 'input_text', text }] } }) + '\n';
  const instruction = (body: string) => '# AGENTS.md instructions for /unrelated\n\n<INSTRUCTIONS>\n' + body + '\n</INSTRUCTIONS>';
  const global = path.join(codexHome, 'AGENTS.md'), top = path.join(home, 'project/AGENTS.override.md'), sub = path.join(cwd, 'AGENTS.md');
  for (const [p, body] of [[global, 'global'], [top, 'root'], [sub, 'sub'], [path.join(home, 'project/AGENTS.md'), 'ignored'], [path.join(home, 'AGENTS.md'), 'outer']]) fs.writeFileSync(p, body);
  const body = 'global\n\n--- project-doc ---\n\nroot\n\n\nsub';
  fs.writeFileSync(file, row(instruction('unrelated'), 'assistant') + row(instruction(body)) + row(instructionText(prepared)));
  assert.deepEqual(await history.read('thread'), [
    { path: global, source: 'user' }, { path: top, source: 'project' }, { path: sub, source: 'project' }, { path: prepared[0].path, source: 'slcode' },
  ]);
  const typed = JSON.parse(row(instruction(body)));
  typed.payload.internal_chat_message_metadata_passthrough = { content_item_kinds: ['user.text'] };
  fs.writeFileSync(file, JSON.stringify(typed) + '\n' + row(instruction('old content')));
  assert.deepEqual(await history.read('thread'), []);
  fs.writeFileSync(file, row(instructionText([{ ...prepared[0], path: '/wrong/AGENTS.md' }])));
  assert.deepEqual(await history.read('thread'), []);
});
