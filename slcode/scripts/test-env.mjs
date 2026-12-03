// 물려받은 SUPERLITE_* 를 지운다 — 아래 SLCODE_ISOLATE 가 카드 열기·서비스 웹 소켓을 막지만, 카드 길을 보려고 ISOLATE 를 끄는 시험(bare·newopts·children 등)은
// 가짜 SUPERLITE_SOCK 과 함께 이 셸의 진짜 SUPERLITE_SERVICE_WEB 까지 물려받는다 (ticket slcode-flow-next-tool, slcode-isolated-no-card·slcode-isolate-service-web 뒤에도 남긴다). 그 길을 보는 시험은 직접 넣는다
for (const k of Object.keys(process.env)) if (k.startsWith('SUPERLITE_')) delete process.env[k];
// 테스트 프로세스와 그 자식(core)의 env — 테스트가 띄운 세션이 사용자 ~/.claude/sessions 에 오르지 않게 Claude Code 등록을 끈다 (claudePeer.ts).
// 등록을 보는 테스트는 SLCODE_CLAUDE_PEER 를 직접 정한다.
process.env.SLCODE_CLAUDE_PEER ??= '0';
// 테스트가 superlite 터미널 안(SUPERLITE_SOCK)에서 돌아도 사용자 superlite 에 카드를 열지 않는다 — new·resume·import·team new 가 밖처럼 간다 (cli.ts inSuperlite, ticket slcode-isolated-no-card)
process.env.SLCODE_ISOLATE = '1';
// 새 세션이 뒤에서 다른 벤더의 모델 목록을 받아 두는 일(modelCache.prefetchModels)도 끈다 — 세션마다 Claude Code·codex 가 한 번 더 뜬다. 그것을 보는 테스트는 직접 켠다
process.env.SLCODE_MODEL_PREFETCH ??= '0';
// 내장 에이전트 플러그인(builtin/)도 끈다 — 시험이 띄운 세션의 플러그인·flow·명령 목록에 끼지 않게. 내장을 보는 시험은 PKG/builtin 을 직접 본다 (client.ts BUILTIN_DIR)
process.env.SLCODE_BUILTIN_DIR ??= '/nonexistent/slcode-test-no-builtin';
// slcode 가 스스로 만드는 커밋(team merge-worktree)의 이름·메일 — Actions 러너에는 git 설정이 없어 거절된다 (ticket slcode-ci-test-timeout)
process.env.GIT_AUTHOR_NAME ??= 't'; process.env.GIT_AUTHOR_EMAIL ??= 't@t';
process.env.GIT_COMMITTER_NAME ??= 't'; process.env.GIT_COMMITTER_EMAIL ??= 't@t';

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
