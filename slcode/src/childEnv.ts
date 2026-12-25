// 벤더 자식 env 정리 — core.ts 에서 옮겼다 (ticket profile-editor-anywhere 후속). serve 가 읽는 모듈(promptMethods·profileCatalog)이 core.ts 를 import 하면
// core.ts 가 import 시점에 process.env 를 잡아(SDK_ENV) 시험이 HOME 을 격리하기 전의 값이 남는다. 이 모듈은 아무것도 import 하지 않는다.
/** 벤더 자식(claude CLI·codex)에 넘기지 않을 env — 워커 Claude 세션 안에서 띄우면 그 세션의 표식(CLAUDECODE·CLAUDE_CODE_SESSION_ID·
 *  CLAUDE_CODE_CHILD_SESSION·CLAUDE_CODE_ENTRYPOINT·CLAUDE_CODE_MESSAGING_* 등, claude 2.1.282·2.1.300 실측)이 딸려 가 자식이 남의 세션 안이라 여긴다.
 *  사용자 설정은 남긴다 — CLAUDE_CONFIG_DIR 을 지우면 자식이 ~/.claude 를 봐 import·resume 이 "No conversation found" 로 끝났다.
 *  gitignore 꼴: `*` 는 아무 글자, `!` 는 빼지 않는다, 마지막으로 맞은 줄이 정한다. 표식엔 규칙이 없고 버전마다 바뀌어 이 목록만 고친다 (사용자 2026-10-15) */
export const STRIP_ENV = ['CLAUDECODE', 'CLAUDE_*', '!CLAUDE_CONFIG_DIR', '!CLAUDE_CODE_DISABLE_1M_CONTEXT'];

export function stripEnv(env: NodeJS.ProcessEnv, rules: string[] = STRIP_ENV): NodeJS.ProcessEnv {
  const pats = rules.map((r) => ({ keep: r.startsWith('!'), re: new RegExp(`^${r.replace(/^!/, '').replaceAll('*', '.*')}$`) }));
  return Object.fromEntries(Object.entries(env).filter(([k]) => {
    let strip = false;
    for (const p of pats) if (p.re.test(k)) strip = !p.keep;
    return !strip;
  }));
}
