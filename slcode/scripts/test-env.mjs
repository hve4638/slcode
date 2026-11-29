// 테스트 프로세스와 그 자식(core)의 env — 테스트가 띄운 세션이 사용자 ~/.claude/sessions 에 오르지 않게 Claude Code 등록을 끈다 (claudePeer.ts).
// 등록을 보는 테스트는 SLCODE_CLAUDE_PEER 를 직접 정한다.
process.env.SLCODE_CLAUDE_PEER ??= '0';

// 테스트가 os.tmpdir() 바로 아래 만든 임시 폴더는 그 테스트 파일 프로세스가 끝날 때 지운다 (ticket slcode-tests-flaky-under-load).
// 파일마다 지우는 코드를 두면 실패·시간 초과 경로에서 빠져 /tmp 에 수십만 개가 남았다. 프로세스가 끝나면 그 파일의 core·벤더도 내려간 뒤다
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const made = [];
const mkdtempSync = fs.mkdtempSync;
fs.mkdtempSync = (prefix, options) => {
  const dir = mkdtempSync(prefix, options);
  if (path.dirname(path.resolve(String(prefix))) === os.tmpdir()) made.push(dir);
  return dir;
};
process.on('exit', () => { for (const dir of made) try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} });
