// 목록 캐시 (listCache.ts, 사용자 2026-12-10) — 목록을 정하는 결정적인 입력의 해시가 키, 동적인 것(바깥 MCP 도구)은 싣지 않는다
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { listKey, readList, writeList, type ListEntry } from '../src/listCache.ts';

const tmp = (p: string) => fs.mkdtempSync(path.join(os.tmpdir(), `slcode-lc-${p}-`));

test('listKey: 목록을 바꾸는 입력(설정 파일·스킬 폴더·모델·항목 env·막은 도구·~/.claude.json 의 MCP 정의)이면 바뀌고, 세션마다 다른 값·연결 값·~/.claude.json 의 다른 값이면 그대로', () => {
  const home = tmp('home'), cwd = tmp('cwd');
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  const env = { HOME: home, PATH: '/usr/bin', CLAUDE_CODE_DISABLE_ARTIFACT: '1' };
  const o = (x: Record<string, unknown> = {}) => ({ cwd, env, settingSources: ['user', 'project', 'local'], ...x }) as never;
  const k0 = listKey(o());
  assert.equal(listKey(o()), k0, '같은 입력이면 같은 키');
  assert.equal(listKey(o({ env: { ...env, SLCODE_SESSION_ID: 'a', CLAUDE_CODE_SESSION_ID: 'b', ANTHROPIC_API_KEY: 'k', ANTHROPIC_BASE_URL: 'http://x' } })), k0, '세션 id·연결 값은 넣지 않는다');
  assert.notEqual(listKey(o({ model: 'claude-sonnet-5-5' })), k0);
  assert.notEqual(listKey(o({ env: { ...env, CLAUDE_CODE_DISABLE_FEATURE_FLAGS: '1' } })), k0, '항목의 env');
  assert.notEqual(listKey(o({ disallowedTools: ['WebFetch'] })), k0);
  assert.notEqual(listKey(o(), { slcodeMcp: true }), k0, '옵션 밖의 것');
  fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ numStartups: 1 }));
  assert.equal(listKey(o()), k0, '~/.claude.json 의 MCP 정의 밖 값은 넣지 않는다');
  fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ numStartups: 2, projects: { [cwd]: { mcpServers: { a: { command: 'x' } } } } }));
  const k1 = listKey(o());
  assert.notEqual(k1, k0, '이 폴더의 MCP 정의');
  fs.mkdirSync(path.join(home, '.claude/skills/s1'), { recursive: true });
  const k2 = listKey(o());
  assert.notEqual(k2, k1, '사용자 스킬 폴더에 새 스킬');
  fs.writeFileSync(path.join(cwd, 'CLAUDE.md'), 'x');
  assert.notEqual(listKey(o()), k2, '작업 폴더의 CLAUDE.md');
});

test('writeList·readList: 키마다 한 칸, 바깥 MCP 서버 도구는 버리고(slcode 것은 남는다) 오래된 것부터 지워 32개까지', () => {
  const dir = tmp('state');
  const entry = (at: number): ListEntry => ({ at, ready: { tools: ['Bash', 'mcp__slcode__Subagent', 'mcp__github__search'], skills: [], agents: [], plugins: [] }, mcp: [{ name: 'github', status: 'connected' }], skills: [], agents: [], memory: [] });
  assert.equal(readList(dir, 'k'), null);
  writeList(dir, 'k', entry(1));
  assert.deepEqual(readList(dir, 'k')!.ready.tools, ['Bash', 'mcp__slcode__Subagent']);
  assert.deepEqual(readList(dir, 'k')!.mcp, [{ name: 'github', status: 'connected' }], '서버 이름은 남는다');
  for (let i = 0; i < 40; i++) writeList(dir, `k${i}`, entry(100 + i));
  const all = JSON.parse(fs.readFileSync(path.join(dir, 'list-cache.json'), 'utf8'));
  assert.equal(Object.keys(all).length, 32);
  assert.equal(readList(dir, 'k'), null, '가장 오래된 것부터 지운다');
  assert.ok(readList(dir, 'k39'));
});
