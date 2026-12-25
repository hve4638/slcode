// 웹 마크다운 렌더러(web/markdown.js) — 답변 속 링크·이미지 (ticket slcode-append-system-prompt). 화면 없이 HTML 문자열만 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
// @ts-ignore — 빌드 없는 웹 ES 모듈 (tsc 검사 밖)
import { linkTarget, renderInline, renderMarkdown, setFileToken } from '../web/markdown.js';

test('markdown: 이미지·링크 — 웹 주소는 그대로, 로컬 절대 경로는 file?path= 로 (토큰이 있으면 붙인다); data-open 은 superlite 카드가 open 동사에 넘길 대상', () => {
  setFileToken('');
  assert.equal(renderMarkdown('![shot](https://e.com/a.png?x=1&y=2)'),
    '<p><a class="img" href="https://e.com/a.png?x=1&amp;y=2" data-open="https://e.com/a.png?x=1&amp;y=2" target="_blank" rel="noopener"><img src="https://e.com/a.png?x=1&amp;y=2" alt="shot"></a></p>');
  assert.equal(renderMarkdown('see [doc](https://e.com/d)'), '<p>see <a href="https://e.com/d" data-open="https://e.com/d" target="_blank" rel="noopener">doc</a></p>');
  assert.equal(renderMarkdown('![](/tmp/my%20shot.png)'),
    '<p><a class="img" href="file?path=%2Ftmp%2Fmy%20shot.png" data-open="/tmp/my shot.png" target="_blank" rel="noopener"><img src="file?path=%2Ftmp%2Fmy%20shot.png" alt=""></a></p>');
  // 링크 대상은 파일 경로 — # 도 줄 번호도 떼지 않고 serve 가 실제로 있는 파일을 고른다 (ticket slcode-link-hash-in-filename, 사용자 2026-11-11)
  assert.equal(renderMarkdown('[a.ts](/w/a.ts#L12)'), '<p><a href="file?path=%2Fw%2Fa.ts%23L12" data-open="/w/a.ts#L12" target="_blank" rel="noopener">a.ts</a></p>', '#L12 는 그대로 넘긴다');
  assert.match(renderMarkdown('[a.ts:12](/w/a.ts:12)'), /href="file\?path=%2Fw%2Fa\.ts%3A12" data-open="\/w\/a\.ts:12"/, ':12 도 그대로 넘긴다');
  assert.match(renderMarkdown('[r](</w/Paper Review Report #7.md>)'), /href="file\?path=%2Fw%2FPaper%20Review%20Report%20%237\.md" data-open="\/w\/Paper Review Report #7\.md"/, '이름에 든 # 을 자르지 않는다 (보고된 꼴)');
  assert.match(renderMarkdown('[r](/w/Report%20%237.md)'), /data-open="\/w\/Report #7\.md"/, '%23 도 푼다');
  setFileToken('t&1');
  assert.match(renderMarkdown('[x](/w/x.txt)'), /href="file\?path=%2Fw%2Fx\.txt&amp;token=t%261"/);
  setFileToken('');
  assert.equal(renderMarkdown('[x](relative/x.txt) `![a](/b.png)`'), '<p>[x](relative/x.txt) <code>![a](/b.png)</code></p>', 'cwd 를 모르면 상대 경로는 원문, 인라인 코드도 원문');
  assert.equal(renderMarkdown('[x](javascript:alert(1))'), '<p>[x](javascript:alert(1))</p>');
  assert.equal(renderMarkdown('![a" onerror="x](/b.png)'),
    '<p><a class="img" href="file?path=%2Fb.png" data-open="/b.png" target="_blank" rel="noopener"><img src="file?path=%2Fb.png" alt="a&quot; onerror=&quot;x"></a></p>', '따옴표는 속성을 깨지 못한다');
});

test('markdown: sandbox 파일은 웹과 카드에서 절대 경로로 연다 (ticket slcode-sandbox-links)', async (t) => {
  const reply = '[1,000턴 측정 결과](sandbox:/mnt/data/slcode-1000-turns.csv) · [세션 재개 측정 결과](sandbox:/mnt/data/slcode-resume.csv)';
  const absolute = reply.replaceAll('sandbox:', '');
  setFileToken('t&1');
  t.after(() => setFileToken(''));
  assert.equal(renderMarkdown(reply), renderMarkdown(absolute));
  const path = '/mnt/data/sub/한글 결과 #1.csv';
  assert.deepEqual(linkTarget('sandbox:/mnt/data/sub/%ED%95%9C글%20결과%20%231.csv', '/w'),
    { href: `file?path=${encodeURIComponent(path)}&token=t%261`, open: path });
  assert.equal(renderMarkdown(`![그림](<sandbox:${path}.png>)`), renderMarkdown(`![그림](<${path}.png>)`));
  assert.equal(renderMarkdown('`' + reply + '`'), `<p><code>${reply}</code></p>`);
  // @ts-ignore — 카드의 setNoFileUrls 가 다른 시험에 남지 않게 웹 모듈을 따로 읽는다.
  const card = await import('../web/markdown.js?card');
  card.setNoFileUrls();
  assert.equal(card.renderMarkdown(reply), card.renderMarkdown(absolute));
  assert.deepEqual(card.linkTarget('sandbox:/mnt/data/slcode-resume.csv'), { href: '', open: '/mnt/data/slcode-resume.csv' });
});

test('markdown: sandbox 는 /mnt/data/ 아래 파일만 받는다', () => {
  for (const u of [
    'other:/mnt/data/a', 'sandbox://mnt/data/a', 'sandbox:relative', 'sandbox:/tmp/a', 'sandbox:/mnt/data2/a',
    'sandbox:/mnt/data/', 'sandbox:/mnt/data/sub/', 'sandbox:/mnt/data//a', 'sandbox:/mnt/data/./a',
    'sandbox:/mnt/data/../a', 'sandbox:/mnt/data/sub/%2e%2e%2fa', 'sandbox:/mnt/data/..%5ca',
    'sandbox:/mnt/data/%00', 'sandbox:/mnt/data/%zz',
  ]) {
    assert.equal(linkTarget(u, '/w'), null, u);
    assert.equal(renderMarkdown(`[x](${u})`, '/w'), `<p>[x](${u})</p>`);
  }
});

test('markdown: <…> 로 감싼 주소와 상대 경로(./ ../ 맨 이름) — 세션 cwd 기준 절대 경로로 풀어 file?path= 와 data-open 에 (ticket slcode-markdown-relative-links)', () => {
  setFileToken('');
  const link = (p: string) => `href="file?path=${encodeURIComponent(p)}" data-open="${p}"`;
  const has = (out: string, s: string, msg?: string) => assert.ok(out.includes(s), `${msg ?? ''}\n${out}`);
  has(renderMarkdown('[t.py](<./net/conv/t.py>)에서', '/home/u/proj'), `<a ${link('/home/u/proj/net/conv/t.py')} target="_blank" rel="noopener">t.py</a>에서`, '보고된 꼴');
  has(renderMarkdown('[a](</tmp/my shot.png>)'), link('/tmp/my shot.png'), '꺾쇠 안은 공백 포함');
  has(renderMarkdown('[a](../x/./y.md#L3)', '/home/u/proj'), link('/home/u/x/y.md#L3'), '.. 와 . 를 정리하고 # 은 남긴다');
  has(renderMarkdown('[a](a.py)', '/w'), link('/w/a.py'), '맨 이름도 cwd 기준 (사용자 결정 2026-10-18)');
  assert.match(renderMarkdown('![c](out/c.png)', '/w'), /<img src="file\?path=%2Fw%2Fout%2Fc\.png" alt="c">/, '이미지도 같은 규칙');
  assert.match(renderMarkdown('[a](..\\x\\a.ts)', 'C:\\w\\p'), /data-open="C:\\w\\x\\a\.ts"/, 'Windows cwd 는 \\ 로 잇는다');
  has(renderMarkdown('[a](a)', '/'), link('/a'), 'cwd 가 / 로 끝나도 구분자는 하나');
  assert.match(renderMarkdown('[a](../a)', 'C:\\'), /data-open="C:\\a"/, '루트 위로는 못 올라간다');
  assert.match(renderMarkdown('[a](<https://e.com/a>)'), /href="https:\/\/e\.com\/a" data-open="https:\/\/e\.com\/a"/);
  assert.equal(renderMarkdown('[x](javascript:alert(1)) [y](<mailto:a@b>) [z](#top)', '/w'), '<p>[x](javascript:alert(1)) [y](&lt;mailto:a@b&gt;) [z](#top)</p>', '다른 scheme·앵커는 원문');
  assert.equal(renderMarkdown('그 [메모](참고 자료) 처럼', '/w'), '<p>그 [메모](참고 자료) 처럼</p>', '꺾쇠 없이 공백이 든 괄호는 원문');
});

test('markdown: 목록 중첩 — 표지보다 깊게 들여쓴 줄은 그 항목에 속한다 (2칸도 하위), 빈 줄로 띄운 항목은 한 목록, 번호는 원문의 첫 번호부터 (ticket slcode-markdown-nested-list)', () => {
  assert.equal(renderMarkdown('1. 폴더 이름표\n    - 가: 없앰\n    - 나: 남김\n2. 입력 칸\n    - 가: 같은 칸\n3. 끝'),
    '<ol><li>폴더 이름표<ul><li>가: 없앰</li><li>나: 남김</li></ul></li><li>입력 칸<ul><li>가: 같은 칸</li></ul></li><li>끝</li></ol>', '보고된 꼴: 번호 아래 4칸 불릿');
  assert.equal(renderMarkdown('- a\n  - b\n    - c\n- d'), '<ul><li>a<ul><li>b<ul><li>c</li></ul></li></ul></li><li>d</li></ul>', '2칸씩 세 단계');
  assert.equal(renderMarkdown('1. a\n  1. b\n  2. c\n2. d'), '<ol><li>a<ol><li>b</li><li>c</li></ol></li><li>d</li></ol>', '번호 아래 2칸 번호도 하위 (CommonMark 는 형제로 본다)');
  assert.equal(renderMarkdown('- a\n  more\n- b'), '<ul><li>a<br>more</li><li>b</li></ul>', '들여쓴 이어진 줄은 같은 항목');
  assert.equal(renderMarkdown('1. a\n\n   para\n\n2. b'), '<ol><li>a<p>para</p></li><li>b</li></ol>', '빈 줄 뒤 들여쓴 문단도 항목 안, 번호는 이어진다');
  assert.equal(renderMarkdown('1. run\n   ```sh\n   ls -a\n     x\n   ```\n2. done'),
    '<ol><li>run<pre><code class="lang-sh">ls -a\n  x</code></pre></li><li>done</li></ol>', '항목 안 코드 펜스는 상대 들여쓰기를 지킨다');
  assert.equal(renderMarkdown('1. a\n\n2. b\n\n3. c'), '<ol><li>a</li><li>b</li><li>c</li></ol>', '빈 줄로 띄운 항목');
  assert.equal(renderMarkdown('1. a\n- x\n2. b'), '<ol><li>a</li></ol><ul><li>x</li></ul><ol start="2"><li>b</li></ol>', '꼴이 바뀌면 목록이 끊기고, 번호는 원문대로');
  assert.equal(renderMarkdown('- a\n- b\n\ntext'), '<ul><li>a</li><li>b</li></ul><p>text</p>', '들여쓰지 않은 문단은 목록 밖');
});

test('markdown: 감싸지 않은 웹 주소·host:port·파일 경로도 링크 — 끝의 문장 부호·조사·짝 없는 괄호는 밖으로, 이미 링크인 것과 코드 펜스는 그대로 (ticket auto-link-paths)', () => {
  setFileToken('');
  const a = (open: string, text = open, href = open) => `<a href="${href}" data-open="${open}" target="_blank" rel="noopener">${text}</a>`;
  const f = (p: string, text = p) => a(p, text, `file?path=${encodeURIComponent(p)}`);
  assert.equal(renderMarkdown('브라우저에서 http://127.0.0.1:8742/?ws&proto 를 새로 고치면'), `<p>브라우저에서 ${a('http://127.0.0.1:8742/?ws&amp;proto')} 를 새로 고치면</p>`, '보고된 꼴');
  assert.equal(renderMarkdown('데모: http://127.0.0.1:8724/?pv=A'), `<p>데모: ${a('http://127.0.0.1:8724/?pv=A')}</p>`);
  assert.equal(renderMarkdown('https://e.com/a를 보세요. (https://e.com/b) https://e.com/c.'), `<p>${a('https://e.com/a')}를 보세요. (${a('https://e.com/b')}) ${a('https://e.com/c')}.</p>`, '붙은 조사, 괄호, 마침표');
  assert.equal(renderMarkdown('see https://en.wikipedia.org/wiki/A_(b), ok'), `<p>see ${a('https://en.wikipedia.org/wiki/A_(b)')}, ok</p>`, '짝 맞는 괄호는 주소에 남긴다');
  assert.equal(renderMarkdown('"https://e.com/q" <https://e.com/r>'), `<p>&quot;${a('https://e.com/q')}&quot; ${a('https://e.com/r')}</p>`, '따옴표에서 끊기고 꺾쇠는 뗀다');
  assert.equal(renderMarkdown('서버는 localhost:8797 과 127.0.0.1:8797/x.'), `<p>서버는 ${a('http://localhost:8797', 'localhost:8797')} 과 ${a('http://127.0.0.1:8797/x', '127.0.0.1:8797/x')}.</p>`, 'host:port 는 http:// 로');
  assert.equal(renderMarkdown('파일 /w/src/a.ts:12, /w/b.md#L3 와 /w/c.txt를 고쳤다.'), `<p>파일 ${f('/w/src/a.ts:12')}, ${f('/w/b.md#L3')} 와 ${f('/w/c.txt')}를 고쳤다.</p>`, 'file:line, #L, 붙은 조사');
  assert.equal(renderMarkdown('(/w/a.ts) C:\\w\\a.ts'), `<p>(${f('/w/a.ts')}) ${f('C:\\w\\a.ts')}</p>`, '괄호 안, Windows 경로');
  assert.equal(renderMarkdown('/side 를 치고 and/or 1/2 TCP/IP feat/auto-link'), '<p>/side 를 치고 and/or 1/2 TCP/IP feat/auto-link</p>', '조각 하나뿐인 명령, 단어 사이 / 는 원문');
  assert.equal(renderMarkdown('see web/app.js:3 and ./x/y', '/w'), `<p>see ${f('/w/web/app.js:3', 'web/app.js:3')} and ${f('/w/x/y', './x/y')}</p>`, '상대 경로는 cwd 기준');
  assert.equal(renderMarkdown('see web/app.js and ./x/y'), '<p>see web/app.js and ./x/y</p>', 'cwd 를 모르면 상대 경로는 원문');
  assert.equal(renderMarkdown('[doc](https://e.com/d) [https://e.com/x](https://e.com/y) [/w/a](/w/a)'),
    `<p>${a('https://e.com/d', 'doc')} ${a('https://e.com/y', 'https://e.com/x')} ${f('/w/a')}</p>`, '이미 링크인 것은 겹쳐 감싸지 않는다');
  assert.equal(renderMarkdown('**https://e.com/s** *http://e.com/t*'), `<p><strong>${a('https://e.com/s')}</strong> <em>${a('http://e.com/t')}</em></p>`);
  assert.equal(renderMarkdown('```\ncat /w/a.txt http://e.com\n```'), '<pre><code>cat /w/a.txt http://e.com</code></pre>', '코드 펜스는 원문');
  assert.equal(renderMarkdown('`/w/a.ts:12` `http://127.0.0.1:8797` `cat /w/a.txt` `/side`'),
    `<p>${f('/w/a.ts:12', '<code>/w/a.ts:12</code>')} ${a('http://127.0.0.1:8797', '<code>http://127.0.0.1:8797</code>')} <code>cat /w/a.txt</code> <code>/side</code></p>`, '인라인 코드는 내용 전체가 주소·경로 하나일 때만, 코드 모양 그대로 (사용자 2026-12-13)');
  assert.equal(renderMarkdown('- http://e.com/a\n\n| a |\n|---|\n| /w/b.c |'), `<ul><li>${a('http://e.com/a')}</li></ul><table><thead><tr><th>a</th></tr></thead><tbody><tr><td>${f('/w/b.c')}</td></tr></tbody></table>`, '목록·표 안');
});

test('markdown: renderInline — 질문 카드의 한 줄 글도 같은 링크 규칙 (ticket auto-link-paths)', () => {
  assert.equal(renderInline('데모: http://127.0.0.1:8724/?pv=A\n**b**'), '데모: <a href="http://127.0.0.1:8724/?pv=A" data-open="http://127.0.0.1:8724/?pv=A" target="_blank" rel="noopener">http://127.0.0.1:8724/?pv=A</a><br><strong>b</strong>');
});

test('markdown: 굵게·기울임·링크 글 안의 인라인 코드 — 코드를 사이에 둔 짝도 맞춘다, 코드 안 글자는 그대로 (ticket bold-with-inline-code)', () => {
  setFileToken('');
  const a = (open: string, text: string, href = open) => `<a href="${href}" data-open="${open}" target="_blank" rel="noopener">${text}</a>`;
  assert.equal(renderMarkdown('**1. `a`에 `b` 옵션?**'), '<p><strong>1. <code>a</code>에 <code>b</code> 옵션?</strong></p>', '보고된 꼴');
  assert.equal(renderMarkdown('- **`a`란?** 사람이'), '<ul><li><strong><code>a</code>란?</strong> 사람이</li></ul>', '목록 안');
  assert.equal(renderMarkdown('**문제:** 지금은'), '<p><strong>문제:</strong> 지금은</p>', '코드 없는 굵게');
  assert.equal(renderMarkdown('*`a` 다음*'), '<p><em><code>a</code> 다음</em></p>', '기울임');
  assert.equal(renderMarkdown('[`a.ts` 파일](https://e.com/x)'), `<p>${a('https://e.com/x', '<code>a.ts</code> 파일')}</p>`, '링크 글');
  assert.equal(renderMarkdown('[`/w/a.ts`](/w/a.ts) `/w/b.ts`'), `<p>${a('/w/a.ts', '<code>/w/a.ts</code>', 'file?path=%2Fw%2Fa.ts')} ${a('/w/b.ts', '<code>/w/b.ts</code>', 'file?path=%2Fw%2Fb.ts')}</p>`, '링크 글 안 코드는 다시 링크로 감싸지 않는다');
  assert.equal(renderMarkdown('**`a*b`** `**x**` `[l](https://e.com)`'), '<p><strong><code>a*b</code></strong> <code>**x**</code> <code>[l](https://e.com)</code></p>', '코드 안 * 와 [](…) 는 원문');
  assert.equal(renderMarkdown('![`x` 그림](/b.png)'), '<p><a class="img" href="file?path=%2Fb.png" data-open="/b.png" target="_blank" rel="noopener"><img src="file?path=%2Fb.png" alt="x 그림"></a></p>', '이미지 alt 는 글자만');
  assert.equal(renderMarkdown('[x](`/a`) [y](<`b`>)', '/w'), '<p>[x](<code>/a</code>) [y](&lt;<code>b</code>&gt;)</p>', '주소 자리의 코드는 링크로 풀지 않는다');
  assert.equal(renderInline('**`a` 를 쓸까요?**'), '<strong><code>a</code> 를 쓸까요?</strong>', '질문 카드도 같은 inline');
});
