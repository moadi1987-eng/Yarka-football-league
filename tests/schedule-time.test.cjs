const test = require('node:test');
const assert = require('node:assert/strict');
const time = require('../schedule.js');

test('Israel midnight changes the calendar day even on clients in other zones', () => {
  assert.equal(time.today(Date.parse('2026-12-31T21:59:59Z')), '2026-12-31');
  assert.equal(time.today(Date.parse('2026-12-31T22:00:00Z')), '2027-01-01');
  assert.equal(time.today(Date.parse('2026-07-01T21:00:00Z')), '2026-07-02');
  assert.equal(time.hm('2026-07-01T21:00:00+00:00'), '00:00');
});

test('calendar day offsets include leap days and weeks start on Sunday', () => {
  assert.equal(time.add('2024-03-01', -1), '2024-02-29');
  assert.equal(time.add('2026-12-31', 1), '2027-01-01');
  assert.equal(time.week('2026-12-19'), '2026-12-13');
  assert.equal(time.week('2026-12-20'), '2026-12-20');
  assert.equal(time.week('2027-01-02'), '2026-12-27');
});

test('the next Hebrew weekday includes today and wraps over Saturday', () => {
  assert.equal(time.day('2026-12-19'), 'שבת');
  assert.equal(time.day('2026-12-23'), 'רביעי');
  assert.equal(time.nextDay('שבת', '2026-12-19'), '2026-12-19');
  assert.equal(time.nextDay('ראשון', '2026-12-19'), '2026-12-20');
  assert.equal(time.nextDay('רביעי', '2026-12-24'), '2026-12-30');
});

test('Wednesday and Saturday starts use Israel time with both SQL and form precision', () => {
  assert.equal(time.starts({ game_date: '2026-12-23', start_time: '20:00' }), Date.parse('2026-12-23T18:00:00Z'));
  assert.equal(time.starts({ game_date: '2026-07-04', start_time: '08:00:00' }), Date.parse('2026-07-04T05:00:00Z'));
});

test('games finish in Israel time at the scheduled end or at the following midnight', () => {
  const game = { game_date: '2026-12-31', start_time: '20:00:00' };
  assert.equal(time.ends({ ...game, end_time: '22:00' }), Date.parse('2026-12-31T20:00:00Z'));
  assert.equal(time.ends({ ...game, end_time: '20:00' }), time.starts(game));
  for (const end_time of [undefined, null, ' ', '00:00:00', '24:00']) {
    assert.equal(time.ends({ ...game, end_time }), Date.parse('2026-12-31T22:00:00Z'));
  }
  assert.equal(time.ends({ ...game, end_time: '02:15:00' }), Date.parse('2027-01-01T00:15:00Z'));
});

test('an overnight finish follows the local calendar across Israeli clock changes', () => {
  const times = { start_time: '23:30', end_time: '04:30' };
  assert.equal(time.ends({ ...times, game_date: '2026-03-26' }), Date.parse('2026-03-27T01:30:00Z'));
  assert.equal(time.ends({ ...times, game_date: '2026-10-24' }), Date.parse('2026-10-25T02:30:00Z'));
});

test('opening uses the previous calendar day even on a change of UTC offset', () => {
  assert.equal(time.openingISO('2027-01-01', '12:00'), '2026-12-31T10:00:00.000Z');
  assert.equal(time.openingISO('2026-07-04', '00:15'), '2026-07-02T21:15:00.000Z');
  assert.equal(time.openingISO('2026-03-27', '12:00'), '2026-03-26T10:00:00.000Z');
  assert.equal(time.openingISO('2026-03-28', '12:00'), '2026-03-27T09:00:00.000Z');
  assert.equal(time.openingISO('2026-10-25', '12:00'), '2026-10-24T09:00:00.000Z');
  assert.equal(time.openingISO('2026-10-26', '12:00'), '2026-10-25T10:00:00.000Z');
});

test('ambiguous and skipped hours follow the standard-time offset used by PostgreSQL', () => {
  assert.equal(time.openingISO('2026-03-28', '02:30'), '2026-03-27T00:30:00.000Z');
  assert.equal(time.openingISO('2026-10-26', '01:30'), '2026-10-24T23:30:00.000Z');
});
