// 답 맨 아래의 링크 단추 (ticket reply-link-buttons) — 태그 꺼내기(web/links.js extractLinks)·이름 짓기·주소 풀기(web/markdown.js linkTarget). 단추 모양은 데모로 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
// @ts-ignore — 빌드 없는 웹 ES 모듈 (tsc 검사 밖)
import { extractLinks, linkLabel } from '../web/links.js';
// @ts-ignore
import { linkTarget } from '../web/markdown.js';
import { SLCODE_PROMPT } from '../src/prompt.ts';

test('extractLinks: 태그를 글에서 빼고 주소·이름을 모은다 — 태그만 있던 줄은 줄째로, 글 중간이면 빈칸 하나', () => {
  assert.deepEqual(extractLinks('보고서입니다.\n<slcode-link href="/a/index.html">보고서</slcode-link>\n<slcode-link href="http://127.0.0.1:8773">데모</slcode-link>'), {
    text: '보고서입니다.', links: [{ href: '/a/index.html', label: '보고서' }, { href: 'http://127.0.0.1:8773', label: '데모' }],
  });
  assert.deepEqual(extractLinks('고친 곳 <slcode-link href="/a/b.ts:12"/> 첫 줄'), { text: '고친 곳 첫 줄', links: [{ href: '/a/b.ts:12', label: '' }] }, '이름 없는 꼴');
  assert.deepEqual(extractLinks('<slcode-link href="/a">A</slcode-link><slcode-link href="/a">B</slcode-link>끝').links, [{ href: '/a', label: 'A' }], '같은 주소는 한 번');
  assert.deepEqual(extractLinks('<slcode-link href="/a?x=1&amp;y=2">a &amp; b</slcode-link>').links, [{ href: '/a?x=1&y=2', label: 'a & b' }], 'HTML 엔티티는 푼다');
});

test('extractLinks: 코드 펜스·인라인 코드 안의 태그는 글이다', () => {
  const fenced = '```\n<slcode-link href="/x">x</slcode-link>\n```';
  assert.deepEqual(extractLinks(fenced), { text: fenced, links: [] });
  const inline = '이렇게 `<slcode-link href="/x">x</slcode-link>` 씁니다';
  assert.deepEqual(extractLinks(inline), { text: inline, links: [] });
});

test('extractLinks: 스트리밍 중 글 끝의 덜 온 태그와 태그 머리는 숨긴다, 끝이 아니면 그대로', () => {
  assert.equal(extractLinks('보세요 <slcode-link href="/tmp/a').text, '보세요');
  assert.equal(extractLinks('보세요 <slcode-li').text, '보세요 ');
  assert.equal(extractLinks('보세요 <sl').text, '보세요 ');
  assert.equal(extractLinks('a < b').text, 'a < b');
  assert.equal(extractLinks('<slcode-link href="/a\n다음 줄').text, '<slcode-link href="/a\n다음 줄', '끝 줄이 아니면 글');
});

test('linkLabel: 웹 주소는 host + 경로, 파일은 마지막 조각', () => {
  assert.equal(linkLabel('http://127.0.0.1:8773/'), '127.0.0.1:8773');
  assert.equal(linkLabel('https://github.com/a/b?x=1'), 'github.com/a/b');
  assert.equal(linkLabel('/tmp/proj/server.ts:12'), 'server.ts:12');
  assert.equal(linkLabel('C:\\a\\b.txt'), 'b.txt');
});

test('linkTarget: 본문 링크와 같은 규칙으로 href·open 을 푼다', () => {
  assert.deepEqual(linkTarget('https://e.com/a?b=1&c=2'), { href: 'https://e.com/a?b=1&c=2', open: 'https://e.com/a?b=1&c=2' });
  assert.deepEqual(linkTarget('/tmp/a b.md'), { href: 'file?path=%2Ftmp%2Fa%20b.md', open: '/tmp/a b.md' });
  assert.deepEqual(linkTarget('docs/r.md', '/w'), { href: 'file?path=%2Fw%2Fdocs%2Fr.md', open: '/w/docs/r.md' }, '상대 경로는 세션 폴더 기준');
  assert.equal(linkTarget('docs/r.md'), null, '폴더를 모르는 상대 경로');
  assert.equal(linkTarget('javascript:alert(1)'), null);
});

test('고정 지시가 태그 꼴을 알린다', () => {
  assert.match(SLCODE_PROMPT, /<slcode-link href="[^"]*">name<\/slcode-link>/);
  assert.match(SLCODE_PROMPT, /<slcode-link href="…"\/>/);
});
