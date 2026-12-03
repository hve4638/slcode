// release-check 의 판 번호 항목 (ticket slcode-small-fixes-1204) — 시험판에서 정식판으로 올릴 때도 판 번호를 고친다.
// 임시 git repo 에 release-check 가 읽는 파일만 두고 돌린다. release.sh 는 실패하는 가짜라 빌드 뒤 항목은 건너뛴다
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, copyFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const repo = fileURLToPath(new URL('../../', import.meta.url));

function check(tagged: string, current: string, binary: string, args: [string, string]) {
  const d = mkdtempSync(join(tmpdir(), 'slcode-relcheck-'));
  for (const dir of ['.github/workflows', 'slcode/scripts', 'slcode/slcode-plugin', 'slcode/builtin']) mkdirSync(join(d, dir), { recursive: true });
  for (const f of ['main.js', '.github/workflows/release.yml', 'slcode/scripts/release-check.mjs', 'slcode/scripts/workflowStep.mjs']) copyFileSync(join(repo, f), join(d, f));
  writeFileSync(join(d, 'slcode/scripts/release.sh'), '#!/bin/sh\nexit 1\n');
  chmodSync(join(d, 'slcode/scripts/release.sh'), 0o755);
  writeFileSync(join(d, 'slcode/slcode-plugin/package.json'), '{ "version": "0.1.0" }\n');
  const versions = (v: string, b: string) => {
    writeFileSync(join(d, 'plugin.json'), `{\n  "id": "slcode",\n  "version": "${v}",\n  "binary": { "repo": "x/slcode", "version": "${b}" }\n}\n`);
    writeFileSync(join(d, 'slcode/package.json'), `{\n  "name": "slcode",\n  "version": "${v}"\n}\n`);
  };
  const git = (...a: string[]) => assert.equal(spawnSync('git', ['-C', d, ...a]).status, 0, a.join(' '));
  versions(tagged, `^${tagged}`);
  git('init', '-q'); git('add', '-A'); git('commit', '-qm', 'x'); git('tag', `v${tagged}`);
  versions(current, binary);
  const r = spawnSync(process.execPath, [join(d, 'slcode/scripts/release-check.mjs'), ...args], { encoding: 'utf8' });
  const row = r.stdout.split('\n').find((l) => l.startsWith(' 1 ')) ?? r.stdout + r.stderr;
  const plugin = JSON.parse(readFileSync(join(d, 'plugin.json'), 'utf8'));
  const pkg = JSON.parse(readFileSync(join(d, 'slcode/package.json'), 'utf8'));
  return { row, plugin: `${plugin.version} ${plugin.binary.version}`, pkg: pkg.version };
}

test('release-check 판 번호: 옛 판에서 새 판으로 올린다', () => {
  const r = check('0.10.0', '0.10.0', '^0.10.0', ['0.10.0', '0.11.2']);
  assert.match(r.row, /PASS/, r.row);
  assert.equal(r.plugin, '0.11.2 ^0.11.2');
  assert.equal(r.pkg, '0.11.2');
});

test('release-check 판 번호: 새 판의 시험판에서 정식판으로 올린다', () => {
  const r = check('0.10.0', '0.11.2-unstable.1', '0.11.2-unstable.1', ['0.10.0', '0.11.2']);
  assert.match(r.row, /PASS/, r.row);
  assert.match(r.row, /0\.11\.2-unstable\.1 → 0\.11\.2/, r.row);
  assert.equal(r.plugin, '0.11.2 ^0.11.2');
  assert.equal(r.pkg, '0.11.2');
});

test('release-check 판 번호: 옛 판보다 낮거나 새 판보다 높은 판은 고치지 않고 FAIL', () => {
  for (const cur of ['0.9.0', '0.11.3']) {
    const r = check('0.10.0', cur, `^${cur}`, ['0.10.0', '0.11.2']);
    assert.match(r.row, /FAIL/, r.row);
    assert.equal(r.plugin, `${cur} ^${cur}`);
  }
});
