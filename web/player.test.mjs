import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanHand, cleanName, summary } from './player.js';
import { describe } from './why.js';

test('ids ignore case and outer spaces, and allow Korean', () => {
  assert.equal(cleanName('  JunPark '), 'junpark');
  assert.equal(cleanName('홍길동'), '홍길동');
  assert.equal(cleanName('홍길동'.normalize('NFD')), '홍길동');
  for (const bad of ['', 'a', 'a b', '<b>x', 'x'.repeat(21), '../x']) assert.equal(cleanName(bad), null, bad);
});

const hand = { key: 'abcdefgh-1', id: 'ab12', at: 5, choices: [1, 0], marks: [[0, 'best'], [1, 'big']], loss: 1.5, byStreet: [0, 1.5, 0, 0] };

test('keeps only well-formed hands and known fields', () => {
  assert.deepEqual(cleanHand({ ...hand, pending: true, note: 'x' }), hand);
  const bad = [null, 3, {}, { ...hand, key: 'x' }, { ...hand, id: '../a' }, { ...hand, choices: [1] }, { ...hand, loss: -1 }, { ...hand, marks: [[0, 'best'], [4, 'big']] }, { ...hand, byStreet: [0] }];
  for (const x of bad) assert.equal(cleanHand(x), null);
});

test('counts right decisions, for each street too', () => {
  const s = summary([hand, { ...hand, marks: [[0, 'mixed'], [1, 'never']] }]);
  assert.deepEqual([s.hands, s.decisions, s.right, s.loss], [2, 4, 2, 3]);
  assert.deepEqual(s.streets[1], { decisions: 2, right: 0, loss: 3 });
});

test('names hands and draws', () => {
  const name = (hole, board) => describe(hole.split(' '), board.split(' ')).join(', ');
  const cases = [
    ['Ah Kd', 'As 7c 2d', '탑페어'],
    ['Kh Qd', 'As Kc 2d', '세컨드 페어'],
    ['2h Qd', 'As Kc 2d', '낮은 페어'],
    ['Kh Kd', 'Qs 7c 2d', '오버페어'],
    ['8h 8d', 'Qs 7c 2d', '포켓 페어'],
    ['7h 7d', 'Qs 7c 2d', '셋'],
    ['7h Kd', 'Qs 7c 7d', '트리플'],
    ['Ah Kd', '7s 7c 7d', '보드에 깔린 트리플'],
    ['Qh 7d', 'Qs 7c 2d', '투페어'],
    ['Qh 3d', 'Qs 7c 7d', '탑페어'],
    ['Ah 5h', 'Kh 9h 2c', 'A 하이, 플러시 드로우'],
    ['Jh Td', '9s 8c 2d', 'J 하이, 양방 스트레이트 드로우'],
    ['Ah 5d', '4s 3c Kd', 'A 하이, 거트샷'],
    ['Ah 5d', '4s 3c 2d', '스트레이트'],
    ['Ah 5h', 'Kh 9h 2h', '플러시'],
    ['Jh Td', '9s 8c 2d 3s 4c', 'J 하이'],
    ['2h 3d', 'As Ks Qs Js 9s', '보드에 깔린 플러시'],
    ['Kh Kd', 'Ks 7c 7d', '풀하우스'],
  ];
  for (const [hole, board, expected] of cases) assert.equal(name(hole, board), expected, `${hole} on ${board}`);
});
