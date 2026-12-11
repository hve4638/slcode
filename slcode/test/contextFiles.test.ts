// 지침 파일 삽입 (ticket profile-default-trim) — slcode 가 CLAUDE.md·AGENTS.md 를 고르고 import 를 풀어 싣는 규칙
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { instructionFiles, instructionText } from '../src/contextFiles.ts';
import { claudeLoad } from '../src/profiles.ts';

const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'slcode-ctx-')));
const write = (root: string, files: Record<string, string>) => {
  for (const [f, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), text); }
};
/** 실은 파일 — root 기준 경로와 종류 */
const got = (root: string, mode: Parameters<typeof instructionFiles>[0], cwd = 'repo/app', user = false) =>
  instructionFiles(mode, path.join(root, cwd), path.join(root, 'home/.claude'), user).map((f) => [path.relative(root, f.path), f.kind]);

test('고르는 규칙: claude-first 는 Claude Code 와 같다 — CLAUDE.md 류가 위 폴더 어디에든 있으면 AGENTS.md 는 싣지 않는다. agents-first 는 반대, both 는 폴더마다 CLAUDE.md 류 뒤에 AGENTS.md 류', () => {
  const root = tmp();
  write(root, { 'repo/CLAUDE.md': 'top', 'repo/app/AGENTS.md': 'agents', 'repo/app/CLAUDE.local.md': 'mine', 'repo/app/.claude/AGENTS.md': 'dot agents' });
  assert.deepEqual(got(root, 'claude-first'), [['repo/CLAUDE.md', 'project'], ['repo/app/CLAUDE.local.md', 'local']], '위 폴더부터, CLAUDE.local.md 도 CLAUDE.md 류로 센다');
  assert.deepEqual(got(root, 'agents-first'), [['repo/app/AGENTS.md', 'project'], ['repo/app/.claude/AGENTS.md', 'project']]);
  assert.deepEqual(got(root, 'both'), [['repo/CLAUDE.md', 'project'], ['repo/app/CLAUDE.local.md', 'local'], ['repo/app/AGENTS.md', 'project'], ['repo/app/.claude/AGENTS.md', 'project']]);
  assert.deepEqual(got(root, 'off'), []);
  assert.deepEqual(got(root, null), [], '값이 없으면 Claude Code 에 맡긴다');
  const only = tmp();
  write(only, { 'repo/app/AGENTS.md': 'agents' });
  assert.deepEqual(got(only, 'claude-first'), [['repo/app/AGENTS.md', 'project']], 'CLAUDE.md 류가 없으면 AGENTS.md');
});

test('import: 가져온 파일은 가져온 파일 바로 뒤에, 같은 파일은 한 번만. 프로젝트 파일의 import 는 그 파일이 든 폴더 아래만, 코드·백틱 안은 import 가 아니다. 블록 HTML 주석은 뺀다', () => {
  const root = tmp();
  write(root, {
    'repo/CLAUDE.md': 'top @PRINCIPLES.md and @docs/a.md\n<!-- maintainer note -->\nsee `@not.md` and @../outside.md\n```\n@fenced.md\n```\nend',
    'repo/PRINCIPLES.md': 'principles @docs/a.md', 'repo/docs/a.md': 'a', 'repo/not.md': 'x', 'repo/fenced.md': 'x', 'outside.md': 'secret',
    'repo/app/CLAUDE.md': 'app @../PRINCIPLES.md',
  });
  assert.deepEqual(got(root, 'claude-first'), [['repo/CLAUDE.md', 'project'], ['repo/PRINCIPLES.md', 'project'], ['repo/docs/a.md', 'project'], ['repo/app/CLAUDE.md', 'project']],
    '위 폴더 밖(outside.md)은 따르지 않고, app 의 ../PRINCIPLES.md 도 그 폴더 밖이라 따르지 않는다(이미 실렸다)');
  const top = instructionFiles('claude-first', path.join(root, 'repo/app'), path.join(root, 'home/.claude'), false)[0];
  assert.ok(!top.text.includes('maintainer') && top.text.includes('end'), top.text);
});

test('사용자 지침: user 면 <설정 폴더>/CLAUDE.md 를 맨 앞에 — 그 import 는 다 따른다. 조상의 .claude 가 설정 폴더면 그 안은 프로젝트 지침이 아니다', () => {
  const root = tmp();
  write(root, { 'home/.claude/CLAUDE.md': 'me @../notes.md', 'home/notes.md': 'notes', 'home/.claude/AGENTS.md': 'x', 'home/repo/app/AGENTS.md': 'agents' });
  const files = instructionFiles('claude-first', path.join(root, 'home/repo/app'), path.join(root, 'home/.claude'), true).map((f) => [path.relative(root, f.path), f.kind]);
  assert.deepEqual(files, [['home/.claude/CLAUDE.md', 'user'], ['home/notes.md', 'user'], ['home/repo/app/AGENTS.md', 'project']]);
});

test('글: Claude Code 와 같은 꼴 — 제목, 안내 한 줄, 파일마다 Contents of. 파일이 없으면 빈 글', () => {
  assert.equal(instructionText([]), '');
  const t = instructionText([{ path: '/r/CLAUDE.md', text: 'a', kind: 'project' }, { path: '/r/CLAUDE.local.md', text: 'b', kind: 'local' }]);
  assert.ok(t.startsWith('# Instruction files\n\nCodebase and user instructions are shown below.'), t);
  assert.ok(t.endsWith("Contents of /r/CLAUDE.md (project instructions, checked into the codebase):\n\na\n\nContents of /r/CLAUDE.local.md (user's private project instructions, not checked in):\n\nb"), t);
});

test('claudeLoad: 사용자 설정을 끄고 사용자 CLAUDE.md 를 켜면 slcode 가 싣고, 사용자 설정을 켜면 Claude Code 가 읽으므로 싣지 않는다', () => {
  const root = tmp();
  write(root, { 'home/.claude/CLAUDE.md': 'me', 'home/repo/CLAUDE.md': 'proj' });
  const env = { HOME: path.join(root, 'home') }, cwd = path.join(root, 'home/repo');
  const base = { user: false, project: false, userMd: true, builtinSkills: true, contextFiles: 'claude-first' as const };
  const t = claudeLoad(base, cwd, env, []).instructions;
  assert.ok(t.includes('me') && t.includes('proj'), t);
  assert.ok(!claudeLoad({ ...base, user: true }, cwd, env, []).instructions.includes('global instructions'));
  assert.ok(!claudeLoad({ ...base, userMd: false }, cwd, env, []).instructions.includes('global instructions'));
});
