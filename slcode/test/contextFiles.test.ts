// 지침 파일 삽입 (ticket profile-default-trim) — slcode 가 CLAUDE.md·AGENTS.md 를 고르고 import 를 풀어 싣는 규칙
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { codexReads, slcodeFiles, extraFiles, instructionBody, instructionDir, instructionFiles, instructionText } from '../src/contextFiles.ts';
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
  const base = { user: false, project: false, userMd: true, builtinSkills: true, autoContextFiles: true, contextFiles: 'claude-first' as const };
  const t = claudeLoad(base, cwd, env, []).instructions;
  assert.ok(t.includes('me') && t.includes('proj'), t);
  assert.ok(!claudeLoad({ ...base, user: true }, cwd, env, []).instructions.includes('global instructions'));
  assert.ok(!claudeLoad({ ...base, userMd: false }, cwd, env, []).instructions.includes('global instructions'));
});

test('instructionDir: 세션 폴더의 context/CLAUDE.md 에 쓰고 그 폴더를 — 같은 글이면 다시 쓰지 않고, 빈 글이면 지운다 (ticket instructions-as-reminder)', () => {
  const root = tmp(), file = path.join(root, 'context/CLAUDE.md');
  assert.equal(instructionDir(root, 'A'), path.join(root, 'context'));
  assert.equal(fs.readFileSync(file, 'utf8'), 'A');
  fs.utimesSync(file, 1, 1);
  instructionDir(root, 'A');
  assert.equal(fs.statSync(file).mtimeMs, 1000, '같은 글은 다시 쓰지 않는다');
  assert.equal(instructionDir(root, ''), null);
  assert.equal(fs.existsSync(file), false);
  assert.equal(instructionBody([{ path: '/r/CLAUDE.md', text: 'a', kind: 'project' }]), 'Contents of /r/CLAUDE.md (project instructions, checked into the codebase):\n\na');
});

test('추가 지침 파일: 상대 경로는 작업 폴더 기준, 이미 실린 파일·목록 안 중복은 빼고, 없는 파일은 찾지 못함 — 실린 것은 다른 지침 파일 뒤에 (ticket custom-context-files)', () => {
  const root = tmp();
  write(root, { 'home/.claude/CLAUDE.md': 'me', 'home/repo/CLAUDE.md': 'proj', 'home/repo/docs/RULES.md': 'rules @more.md', 'home/repo/docs/more.md': 'more', 'home/shared/AGENTS.md': 'shared' });
  const cwd = path.join(root, 'home/repo');
  const r = extraFiles('docs/RULES.md\n\n# 주석\n../shared/AGENTS.md\nCLAUDE.md\nnope.md\n./docs/RULES.md\n', cwd, path.join(root, 'home'), [path.join(cwd, 'CLAUDE.md')]);
  assert.deepEqual(r.report.map((x) => [x.line, x.state]), [['docs/RULES.md', 'loaded'], ['../shared/AGENTS.md', 'loaded'], ['CLAUDE.md', 'duplicate'], ['nope.md', 'missing'], ['./docs/RULES.md', 'duplicate']]);
  assert.deepEqual(r.files.map((f) => [path.relative(root, f.path), f.kind]), [['home/repo/docs/RULES.md', 'extra'], ['home/repo/docs/more.md', 'extra'], ['home/shared/AGENTS.md', 'extra']], 'import 도 따른다');
  assert.match(r.text, /Contents of .*RULES\.md \(additional instructions the user chose to load\)/);
  // claudeLoad — 사용자 설정을 읽고 사용자 CLAUDE.md 를 켜면 Claude Code 가 읽으므로 중복, 다른 지침 파일 뒤에 붙는다
  const env = { HOME: path.join(root, 'home') };
  const l = claudeLoad({ user: true, project: false, userMd: true, builtinSkills: true, autoContextFiles: true, contextFiles: 'claude-first', extraFiles: '~/.claude/CLAUDE.md\ndocs/RULES.md' }, cwd, env, []);
  assert.deepEqual(l.extra.report.map((x) => x.state), ['duplicate', 'loaded']);
  assert.ok(l.instructions.indexOf('proj') < l.instructions.indexOf('rules @more.md') && !l.instructions.includes('\n\nme'), l.instructions);
  // Codex 가 스스로 읽는 AGENTS.md
  assert.ok(codexReads(cwd, path.join(root, 'home/.codex')).includes(path.join(cwd, 'AGENTS.md')));
});

test('.slcode 지침은 홈 다음 가장 가까운 Git 루트 한 곳만 읽고 프로젝트 밖 링크와 import를 건너뛴다', () => {
  const root = tmp(), cwd = path.join(root, 'outer/repo/app'), home = path.join(root, 'home');
  assert.deepEqual(slcodeFiles(cwd, home, []), []);
  write(root, {
    'home/.slcode/AGENTS.md': 'global', 'outer/.git': '', 'outer/.slcode/AGENTS.md': 'outer',
    'outer/repo/.git': 'gitdir: ../.git/worktrees/repo', 'outer/repo/app/.slcode/AGENTS.md': 'nested',
    'outer/repo/.slcode/AGENTS.md': 'project @../guide.md @../../outside.md @link',
    'outer/repo/guide.md': 'guide', 'outer/outside.md': 'outside',
  });
  const p = path.join(root, 'outer/repo/.slcode/AGENTS.md');
  fs.symlinkSync('../../outside.md', path.join(path.dirname(p), 'link'));
  const files = slcodeFiles(cwd, home, []);
  assert.deepEqual(files.map((f) => [f.kind, f.text]), [['user', 'global'], ['project', 'project @../guide.md @../../outside.md @link'], ['project', 'guide']]);
  assert.deepEqual(slcodeFiles(cwd, home, [p]).map((f) => f.text), ['global']);
  assert.deepEqual(extraFiles('~/.slcode/AGENTS.md\n../.slcode/AGENTS.md', cwd, home, files.map((f) => f.path)).report.map((r) => r.state), ['duplicate', 'duplicate']);
  fs.unlinkSync(p);
  fs.symlinkSync('../../outside.md', p);
  assert.deepEqual(slcodeFiles(cwd, home, []).map((f) => f.text), ['global']);
  assert.deepEqual(slcodeFiles(home, home, []).map((f) => f.text), ['global']);
});

test('자동 지침은 기본으로 켜고 Claude 지침 끔과 bare를 유지하며 명시적 추가는 독립적이다', async () => {
  const { loadSpec, BUILTIN_PROFILES } = await import('../src/profiles.ts');
  const root = tmp(), cwd = path.join(root, 'repo'), env = { HOME: path.join(root, 'home') };
  write(root, { 'home/.slcode/AGENTS.md': 'home', 'repo/.slcode/AGENTS.md': 'project', 'repo/CLAUDE.md': 'native', 'repo/more.md': 'extra' });
  const load = (units: Record<string, string | boolean>) => claudeLoad(loadSpec(units), cwd, env, []);
  const def = BUILTIN_PROFILES.default.units!;
  const result = load({ ...def, 'slcode.extraContextFiles': '~/.slcode/AGENTS.md\n.slcode/AGENTS.md\nmore.md' });
  assert.deepEqual(result.files.map((f) => f.text), ['native', 'home', 'project', 'extra']);
  assert.deepEqual(result.extra.report.map((f) => f.state), ['duplicate', 'duplicate', 'loaded']);
  assert.deepEqual(load(BUILTIN_PROFILES.bare.units!).files, []);
  assert.deepEqual(load({ ...def, 'slcode.autoContextFiles': false }).files.map((f) => f.text), ['native']);
  assert.deepEqual(load({ ...def, 'claude.contextFiles': 'off', 'slcode.extraContextFiles': 'more.md' }).files.map((f) => f.text), ['extra']);
});
