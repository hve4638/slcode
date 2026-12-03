// /roleas <역할> (ticket slcode-builtin-orchestrate, 사용자 2026-11-30) — 이 세션의 오케스트레이션 역할을 정한다: 역할과 같은 이름의 flow 를 곧바로 시작한다.
// 명령 안에서 `slcode flow enter <역할>` 을 부르고(입력창 위 flow 알약이 바로 뜬다), 그 출력(flow 진입 글)을 다음 턴 컨텍스트로 넣는다 — 화면엔 명령 아래 진입 카드.
// 알림 줄·상태는 두지 않는다(사용자 2026-11-30). exec 는 세션 env 를 받는다(PATH 앞의 그 판 slcode·SLCODE_SESSION_ID, HookRunner env).
// 플러그인 명령이라 Claude 세션에서만 돈다(사용자 결정, Codex·agy 는 ticket slcode-plugin-command-vendors)
import { slcode } from 'slcode/api';

const ROLES = ['orchestrator', 'leader', 'worker'];

slcode.command({
  description: 'Set the orchestration role of this session (starts its flow)',
  argumentHint: '<orchestrator|leader|worker>',
  complete: (c) => (c.index > 0 ? [] : ROLES.filter((r) => r.startsWith(c.value))),
  run: async (cmd) => {
    if (!ROLES.includes(cmd.args)) throw new Error(`role must be one of: ${ROLES.join(', ')}`);
    // 거절(이미 쌓인 같은 flow, 맨 위 flow 가 메인 노드에서 기다리지 않음 등)은 flow 의 글 그대로 — flow 는 시작되지 않는다
    const r = await cmd.exec('slcode', ['flow', 'enter', cmd.args]);
    if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim() || `slcode flow enter ${cmd.args}: exit ${r.code}`);
    cmd.context(r.stdout.trim());
  },
});
