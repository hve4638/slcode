// 출처 판별 — 세션 구성 창(preview.js)과 inspect 창(inspect.js)이 같이 쓴다 (ticket slcode-inspect-readability, 같은 판별을 두 곳에 두지 않는다).
// system prompt 조각의 출처는 core 가 정한다(session.promptPreview 의 blocks — preview.ts labelSystem). 여기는 그 결과를 이름·꼬리표로 바꾸고,
// 첫 메시지에 벤더가 붙인 글(system-reminder·system 역할 메시지)을 문단으로 잘라 이름과 출처를 단다. 출처 정보는 session.sources(src)와 화면의 g(mcp·agentPlugins).

export const ORIGIN = { builtin: 'Claude Code', user: '사용자', project: '프로젝트', local: '프로젝트 local', managed: '관리 정책', slcode: 'slcode', claudeai: 'claude.ai 커넥터', other: '출처 모름' };
// 첫 메시지에서 Claude Code 가 쓰는 안내 문단의 이름 — 모르는 문단은 첫 문장이 이름 (Claude Code 2.1.322 기준)
const CTX_NAMES = [[/^Attribution for git commits/, '커밋 표기 안내'], [/^The following deferred tools/, '나중에 불러오는 도구'], [/^The following MCP servers are configured but failed/, '연결 실패한 MCP'],
  [/^Available agent types/, '서브에이전트 목록'], [/^The following skills are available/, '스킬 목록'], [/^While bypass permissions mode/, '권한 우회 모드 안내'], [/^Today's date is/, '오늘 날짜'],
  [/^\w+ hook additional context/, '훅이 넣은 글']];
// Codex 가 input 의 developer·user 메시지에 붙이는 글 — 맨 앞의 태그나 머리글로 안다 (codex-cli 0.172 기준). 모르는 태그는 태그 이름이 이름
const CODEX_NAMES = [[/^<environment_context>/, '환경 정보'], [/^# AGENTS\.md instructions/, 'AGENTS.md'], [/^<skills_instructions>/, '스킬 목록'], [/^<permissions instructions>/, '권한 안내'],
  [/^<collaboration_mode>/, '협업 모드'], [/^<multi_agent_role>/, '팀 역할'], [/^<multi_agent_mode>/, '팀 모드']];
// system 의 머리글 없는 벤더 조각 — 과금 표지·정체성 한 줄 (Claude Code 2.1.322 기준)
const SYS_NAMES = [[/^x-anthropic-billing-header:/, '과금 표지'], [/^You are Claude Code, Anthropic's official CLI/, '정체성 한 줄']];
const BUILTIN_STYLES = ['Explanatory', 'Learning']; // Claude Code 에 들어 있는 output style — 플러그인 것은 '<플러그인>:<이름>'

export const tagOf = (source, plugin) => (source === 'plugin' ? `플러그인 ${plugin ?? ''}`.trim() : source === 'agent' ? `에이전트 플러그인 ${plugin ?? ''}`.trim() : ORIGIN[source] ?? source);
export const vendorTag = (vendor) => (vendor === 'codex' ? 'Codex' : vendor === 'antigravity' ? 'Antigravity' : 'Claude Code');

// 출처 꼬리표 — Claude Code 플러그인 이름이 에이전트 플러그인이면 그쪽으로. 플러그인 MCP 는 이름이 plugin:<플러그인>:<서버>
export const plugTag = (g, name) => tagOf(g.agentPlugins.includes(name) ? 'agent' : 'plugin', name);
export const mcpTag = (g, m) => { const pl = /^plugin:([^:]+):/.exec(m.name)?.[1]; return m.source === 'plugin' && pl ? plugTag(g, pl) : m.source ? tagOf(m.source) : null; };

/** 도구 이름의 출처 — MCP 도구(mcp__<서버>__)는 그 서버의 출처, 나머지는 벤더가 넣은 도구. inspect 창과 raw 보기가 같이 쓴다 */
export function toolTag(g, vendor, name) {
  const srv = /^mcp__(.+?)__/.exec(name ?? '')?.[1];
  if (!srv) return vendorTag(vendor);
  const m = g.mcp?.find((y) => y.name === srv);
  return (m && mcpTag(g, m)) || (srv === 'slcode' ? 'slcode' : `MCP ${srv}`);
}

/** 첫 메시지(context) 글 하나를 줄로 — Claude Code 가 안내를 빈 줄로 이어 붙이므로 문단에서 자른다: '# 머리글', 첫 줄이 ':' 로 끝나는 안내('The following skills …:'),
 *  MCP 안내 안의 '## 서버', 글 끝의 한 줄 문단('Today's date …'). 머리글 바로 뒤의 안내 문단은 머리글에 붙인다.
 *  CLAUDE.md 를 담은 글('Contents of <경로> …:')은 memory 가 없으면 뺀다(세션 구성 창은 AGENTS.md 탭이 보인다). 있으면 파일마다 한 줄로, file 에 경로 */
export function ctxSplit(t, memory = false) {
  const body = t.replace(/^<system-reminder>\n?/, '').replace(/\n?<\/system-reminder>\s*$/, '');
  if (/^Contents of /m.test(body)) {
    if (!memory) return [];
    const parts = body.split(/^(?=Contents of )/m);
    const head = parts[0].trim();
    return [...(head ? [{ nm: '지시 파일 안내', text: head, server: null }] : []),
      ...parts.slice(1).map((p) => { const file = /^Contents of (\S+)/.exec(p)[1]; return { nm: file.split('/').pop(), text: p.trim(), server: null, file }; })];
  }
  const paras = body.split(/\n{2,}/), out = [];
  const name = (l) => { const known = CTX_NAMES.find(([re]) => re.test(l))?.[1]; if (known) return known; const s = l.replace(/^#+ /, '').replace(/:$/, ''); const one = s.split(/(?<=\.) /)[0].replace(/\.$/, ''); return one.length > 60 ? `${one.slice(0, 59)}…` : one; };
  let fence = false;
  paras.forEach((para, k) => {
    const first = para.split('\n')[0], cur = out.at(-1);
    // git 상태(# gitStatus)는 'Status:'·'Recent commits:' 문단까지 한 줄로 — 통째로 켜고 끄는 조각이다 (세션 구성 프롬프트 탭의 스위치, 사용자 2026-12-01)
    const git = /^# gitStatus$/m.test(para);
    const head = !fence && (/^# \S/.test(first) || (cur?.mcp && /^## \S/.test(first))
      || (/:$/.test(first) && !cur?.git && !(cur && cur.lines.length === 1 && /^#[^\n]*$/.test(cur.lines[0])))
      || (k === paras.length - 1 && !para.includes('\n') && cur));
    if (head || !cur) out.push({ nm: /^## /.test(first) && cur?.mcp ? `MCP 안내: ${first.slice(3).trim()}` : git ? 'git 상태' : name(first), git, lines: [para], mcp: /^# MCP Server Instructions/.test(first) || (cur?.mcp && /^## /.test(first)), server: /^## /.test(first) && cur?.mcp ? first.slice(3).trim() : null });
    else cur.lines.push(para);
    for (const l of para.split('\n')) if (/^```/.test(l)) fence = !fence;
  });
  return out.map((x) => ({ nm: x.nm, text: x.lines.join('\n\n'), server: x.server }));
}

/** 설정 폴더의 output style 파일 — 같은 이름이면 프로젝트 것이 이긴다. src 는 session.sources */
export const styleFile = (src, name) => (src?.styles && name ? ['project', 'user'].map((k) => src.styles.find((y) => y.source === k && y.name === name)).find(Boolean) ?? null : null);

/** 첫 메시지 줄(ctxSplit 의 것)의 출처 — 지시 파일은 그 파일의 출처, output style 은 이름 앞의 플러그인, MCP 안내는 그 서버의 출처, 나머지는 벤더가 쓴 글 */
export function ctxTag(g, src, x) {
  if (g.vendor === 'antigravity') return 'Antigravity'; // agy 가 첫 메시지를 감싸는 글 (ticket slcode-antigravity-vendor)
  if (x.file) { const m = src?.memory?.find((y) => y.path === x.file); return m ? tagOf(m.source) : ORIGIN.other; }
  if (x.server) { const m = g.mcp.find((y) => y.name === x.server); return m ? mcpTag(g, m) : ORIGIN.other; }
  if (x.nm === '훅이 넣은 글') return '훅'; // 어느 훅인지는 글에 없다 — 세션 구성 창의 훅 목록이 출처를 보인다
  const style = /^Output Style: (.+)$/.exec(x.nm)?.[1];
  if (!style) return ORIGIN.builtin;
  if (style.includes(':')) return plugTag(g, style.split(':')[0]);
  if (BUILTIN_STYLES.includes(style)) return ORIGIN.builtin;
  const f = styleFile(src, style);
  return f ? tagOf(f.source) : ORIGIN.other;
}

/** Codex 가 붙인 글의 이름 — 알려진 태그·머리글, 아니면 맨 앞 태그 이름, 그것도 없으면 null */
export function codexName(t) {
  const s = t.trimStart();
  return CODEX_NAMES.find(([re]) => re.test(s))?.[1] ?? /^<([a-z_ ]+)>/.exec(s)?.[1] ?? null;
}

/** system prompt 조각(session.promptPreview 의 block)의 이름과 꼬리표 */
export const blockLabel = (b, vendor) => ({ vendor: `${vendorTag(vendor)} 기본`, prompt: `프로필 프롬프트 ${b.name ?? ''}${b.version ? ` v${b.version}` : ''}`, slcode: 'slcode 지시', team: '팀 지시', plugin: '에이전트 플러그인 지시문' }[b.source] ?? b.source);
export const blockTag = (b, vendor) => ({ vendor: vendorTag(vendor), prompt: '프로필', slcode: 'slcode', team: 'slcode', plugin: '에이전트 플러그인' }[b.source]);

/** 조각 하나를 맨 윗단 머리글(# …, 코드 울타리 안은 빼고)마다 한 줄로 — 첫 머리글 앞의 글은 머리글이 있으면 '첫머리', 없으면 조각 이름. head 는 머리글로 시작하는 줄(고정한 글에서 뺄 수 있는 절, core units.dropSections) */
export function splitHeads(b, vendor) {
  if (b.text == null) return [{ nm: blockLabel(b, vendor), text: null }];
  const parts = [{ nm: null, lines: [] }];
  let fence = false;
  for (const l of b.text.split('\n')) {
    if (/^```/.test(l)) fence = !fence;
    else if (!fence && /^# \S/.test(l)) parts.push({ nm: l.slice(2).trim(), lines: [] });
    parts.at(-1).lines.push(l);
  }
  return parts.map((x) => ({ nm: x.nm ?? (parts.length > 1 ? '첫머리' : SYS_NAMES.find(([re]) => re.test(b.text.trimStart()))?.[1] ?? blockLabel(b, vendor)), head: x.nm != null, text: x.lines.join('\n').replace(/^\n+|\n+$/g, '') })).filter((x) => x.text.trim());
}

/** 요청에 실린 글 하나에서 core 가 출처를 정한 조각(promptPreview 의 blocks 중 벤더가 아닌 것)을 찾아 자른다 — 나머지는 벤더 글.
 *  판별은 core(labelSystem)가 이미 했고, 여기는 같은 글이 이 요청의 어디에 있는지만 찾는다. 결과는 { source, name?, version?, text } */
export function locate(text, blocks) {
  const known = (blocks ?? []).filter((b) => b.source !== 'vendor' && b.text?.trim());
  const hits = [];
  for (const k of known) {
    const t = k.text.trim();
    for (let at = text.indexOf(t); at >= 0; at = text.indexOf(t, at + t.length)) {
      const end = at + t.length;
      if (!hits.some((x) => at < x.end && end > x.at)) hits.push({ at, end, b: k });
    }
  }
  hits.sort((a, b) => a.at - b.at);
  const out = [];
  const push = (b, s) => { const t = s.replace(/^\n+|\n+$/g, ''); if (t.trim()) out.push({ ...b, text: t }); };
  let pos = 0;
  for (const x of hits) { push({ source: 'vendor' }, text.slice(pos, x.at)); push(x.b, text.slice(x.at, x.end)); pos = x.end; }
  push({ source: 'vendor' }, text.slice(pos));
  return out;
}
