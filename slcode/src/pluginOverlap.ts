// 플러그인 겹침 판정 (ticket profile-plugin-conflict, 근거 ws docs/report/agent-toolkit-verify.html 1·2번) — inline 에이전트 플러그인과 Claude 설정 파일로 실리는 플러그인의 이름이 같을 때.
// Claude Code 는 알리지 않는다(2.1.336 실측): inline 이 있으면 같은 이름의 설정 플러그인을 init 에 흔적 없이 빼고, 없으면 같은 이름 둘을 한 이름공간에 함께 싣는다.
// 가려짐은 init 으로 알 수 없어 설정 파일로만 판정한다. 실리는 것은 바꾸지 않고 알리기만 한다
import { MARKETPLACE, type ClaudePlugin } from 'slcode-plugin/agentExport';
import type { PluginOverlap as Overlap } from './protocol.js';

export function pluginOverlaps(agent: string[], claude: ClaudePlugin[]): Overlap[] {
  const out: Overlap[] = [];
  const from = (l: ClaudePlugin[]) => `(${[...new Set(l.map((c) => c.file))].join(', ')})`;
  for (const name of [...new Set(claude.map((c) => c.name))]) {
    const same = claude.filter((c) => c.name === name);
    if (agent.includes(name)) {
      for (const c of same.filter((x) => x.market !== MARKETPLACE)) out.push({ name, kind: 'hidden', ids: [c.id], text: `${c.id} ignored, shadowed by agent plugin ${name} ${from([c])}`, fix: null });
    } else if (same.length > 1) {
      const ids = same.map((c) => c.id), copy = same.some((c) => c.market === MARKETPLACE);
      out.push({ name, kind: 'mixed', ids, text: `${ids.slice(0, -1).join(', ')} and ${ids.at(-1)} both loaded as ${name} ${from(same)}`, fix: copy ? `slcode plugin export ${name} --to claude --remove` : null });
    }
  }
  return out;
}
