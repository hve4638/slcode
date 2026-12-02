// flow 변수의 식 (ticket slcode-orchestrate-role-switch, 사용자 결정 2026-12-02) — `slcode flow var <식>` 한 동사로 넣고 읽는다. 식은 값 하나가 된다.
// 꼴: 넣기 `<flow>:<변수>=<합>` 또는 합. 합은 항을 + · - 로 잇는다. 항은 변수 `<flow>:<변수>`, 수(십진수), 글(큰따옴표, \" \\ 만 벗긴다).
// 타입은 수와 글 둘이고 섞지 않는다 — 수는 + · -, 글은 + 만. 따옴표 없는 글은 변수로 읽힌다(그런 flow·변수가 없으면 부른 쪽이 거절한다).
// 버린 안: flow 이름만 주면 변수 목록(식과 헷갈린다 — flow inspect), 따옴표 없는 글을 flow 가 없으면 글로 보기(이름이 우연히 같으면 다르게 읽힌다)

export type FlowValue = string | number;
type Ref = { flow: string; name: string };
type Term = { ref: Ref } | { num: number } | { str: string };
export type VarExpr = { set?: Ref; terms: { op: '+' | '-'; term: Term }[] };

/** 플로우명 `:` 변수 이름 — flowDef 의 FLOW_NAME·ARG_NAME 과 같은 규칙. 플로우명에 - 가 들어 있어 `1-a:b` 는 플로우 `1-a` 다 */
const REF = /^([A-Za-z0-9][A-Za-z0-9._-]{0,63}):([a-z][a-z0-9_]{0,63})/;
const NUM = /^-?\d+(\.\d+)?/;

export function parseVarExpr(text: string): VarExpr {
  let i = 0;
  const bad = (why: string): never => { throw new Error(`${why} at ${i + 1} in: ${text}`); };
  const space = () => { while (i < text.length && /\s/.test(text[i])) i++; };
  const term = (): Term => {
    space();
    const rest = text.slice(i);
    if (rest[0] === '"') {
      let s = '';
      for (i++; ; i++) {
        if (i >= text.length) bad('unclosed "');
        const c = text[i];
        if (c === '"') { i++; return { str: s }; }
        if (c === '\\' && (text[i + 1] === '"' || text[i + 1] === '\\')) { s += text[++i]; continue; }
        s += c;
      }
    }
    const r = REF.exec(rest);
    if (r) { i += r[0].length; return { ref: { flow: r[1], name: r[2] } }; }
    const n = NUM.exec(rest);
    if (n) { i += n[0].length; return { num: Number(n[0]) }; }
    return bad(rest ? `'${rest.split(/[\s+=]/)[0] || rest[0]}' is not <flow>:<var>, a number or "text"` : 'a value is missing');
  };
  const sum = (): VarExpr['terms'] => {
    const terms: VarExpr['terms'] = [{ op: '+', term: term() }];
    for (space(); i < text.length; space()) {
      const op = text[i];
      if (op !== '+' && op !== '-') bad(`'${text.slice(i)}' is not + or -`);
      i++;
      terms.push({ op: op as '+' | '-', term: term() });
    }
    return terms;
  };
  space();
  const head = REF.exec(text.slice(i));
  if (head && text.slice(i + head[0].length).trimStart().startsWith('=')) {
    i += head[0].length; space(); i++;
    return { set: { flow: head[1], name: head[2] }, terms: sum() };
  }
  return { terms: sum() };
}

/** 합을 계산한다 — read 가 변수 값을 준다(없는 flow·변수는 read 가 던진다). 넣기는 부른 쪽(Flow.setVar)이 한다 */
export function evalVarExpr(e: VarExpr, read: (flow: string, name: string) => FlowValue): FlowValue {
  const value = (t: Term): FlowValue => ('ref' in t ? read(t.ref.flow, t.ref.name) : 'num' in t ? t.num : t.str);
  const show = (t: Term) => ('ref' in t ? `${t.ref.flow}:${t.ref.name}` : 'num' in t ? String(t.num) : JSON.stringify(t.str));
  let acc = value(e.terms[0].term);
  for (const { op, term } of e.terms.slice(1)) {
    const v = value(term);
    if (typeof acc !== typeof v) throw new Error(`cannot ${op === '+' ? 'add' : 'subtract'} ${typeof v === 'number' ? 'a number' : 'text'} ${show(term)} ${op === '+' ? 'to' : 'from'} ${typeof acc === 'number' ? 'a number' : 'text'}; numbers and text do not mix`);
    if (typeof acc === 'string') {
      if (op === '-') throw new Error(`text takes only +; ${show(term)} cannot be subtracted`);
      acc += v as string;
    } else acc = op === '+' ? acc + (v as number) : acc - (v as number);
  }
  return acc;
}

/** CLI 가 찍는 값 — 글은 그대로, 수는 String */
export const valueText = (v: FlowValue) => String(v);
