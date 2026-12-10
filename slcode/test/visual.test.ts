// 답 글 안의 그림 (ticket slcode-inline-visuals) — 태그 나누기(web/visual.js splitVisuals)와 라이브러리 받기(serve web.vendor). 그리기는 데모·headless Chrome 으로 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
// @ts-ignore — 빌드 없는 웹 ES 모듈 (tsc 검사 밖)
import { splitVisuals } from '../web/visual.js';
import { loadWeb, webFiles, webVendor } from '../src/serve.ts';

test('splitVisuals: 글과 그림 조각 — 태그는 줄 머리에서 열고 어디서든 닫는다, 닫히지 않은 그림은 done false', () => {
  assert.deepEqual(splitVisuals('앞 글\n<slcode-visual:mermaid>\ngraph TD\nA-->B\n</slcode-visual>\n뒤 글'), [
    { md: '앞 글' }, { kind: 'mermaid', src: 'graph TD\nA-->B', done: true }, { md: '뒤 글' }]);
  assert.deepEqual(splitVisuals('<slcode-visual:svg><svg/></slcode-visual> 꼬리'), [{ kind: 'svg', src: '<svg/>', done: true }, { md: ' 꼬리' }], '한 줄에 이어 쓴 꼴');
  assert.deepEqual(splitVisuals('글\n<slcode-visual:html>\n<p>열림'), [{ md: '글' }, { kind: 'html', src: '<p>열림', done: false }], '스트리밍 중');
  assert.deepEqual(splitVisuals('  <slcode-visual:vega-lite>{}</slcode-visual>'), [{ kind: 'vega-lite', src: '{}', done: true }], '앞 공백은 허용');
});

test('splitVisuals: 코드 펜스 안의 태그, 문장 속 태그, 모르는 종류는 글로 남는다', () => {
  const fenced = '```\n<slcode-visual:mermaid>\ngraph TD\n</slcode-visual>\n```';
  assert.deepEqual(splitVisuals(fenced), [{ md: fenced }]);
  assert.deepEqual(splitVisuals('이렇게 <slcode-visual:svg> 로 씁니다'), [{ md: '이렇게 <slcode-visual:svg> 로 씁니다' }]);
  assert.deepEqual(splitVisuals('<slcode-visual:png>x</slcode-visual>'), [{ md: '<slcode-visual:png>x</slcode-visual>' }]);
  assert.deepEqual(splitVisuals('그림 없음'), [{ md: '그림 없음' }]);
});

test('web.vendor: 그림 라이브러리는 loadWeb·web.files 에 들지 않고 요청 때 읽는다, 이름은 vendor 폴더 안의 .js 만', () => {
  const web = loadWeb();
  assert.equal([...web.keys()].some((k) => k.startsWith('vendor/')), false, 'serve 마다 메모리에 고정하지 않는다');
  assert.equal(Object.keys(webFiles(web, fs.mkdtempSync(path.join(os.tmpdir(), 'slcode-vis-')), 'superlite').files).some((k) => k.startsWith('vendor/')), false, '카드에 화면 파일과 함께 보내지 않는다');
  for (const n of ['mermaid', 'vega', 'vega-lite', 'vega-embed']) assert.ok(webVendor(`${n}.min.js`).text.length > 50000, n);
  for (const bad of ['../serve.ts', 'vendor/mermaid.min.js', 'mermaid.LICENSE', 'nope.js', 1]) assert.throws(() => webVendor(bad), /bad vendor name|no vendor file/, String(bad));
});
