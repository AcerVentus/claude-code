import test from 'node:test';
import assert from 'node:assert/strict';
import { timecode, parseTimecode, framesToSeconds, secondsToFrame, secondsToFrameCount, frameToSample, frameToMicros, nearestRate, rateLabel, clock, RATES } from '../app/js/core/time.js';

const R30 = { num: 30, den: 1 }, R2997 = { num: 30000, den: 1001 }, R5994 = { num: 60000, den: 1001 }, R23 = { num: 24000, den: 1001 }, R25 = { num: 25, den: 1 };

test('timecode counts frames, seconds, minutes and hours', () => {
  assert.equal(timecode(0, R30), '00:00:00:00');
  assert.equal(timecode(29, R30), '00:00:00:29');
  assert.equal(timecode(30, R30), '00:00:01:00');
  assert.equal(timecode(30 * 3600 + 30 * 61 + 7, R30), '01:01:01:07');
  assert.equal(timecode(25 * 60, R25), '00:01:00:00');
  assert.equal(timecode(24 * 60, R23), '00:01:00:00', '23.976 counts as 24, without dropping');
});

test('drop-frame timecode at 29.97 and 59.94 follows the clock', () => {
  // the known fixed points of drop-frame counting
  assert.equal(timecode(1799, R2997), '00:00:59;29');
  assert.equal(timecode(1800, R2997), '00:01:00;02');
  assert.equal(timecode(17981, R2997), '00:09:59;29');
  assert.equal(timecode(17982, R2997), '00:10:00;00');
  assert.equal(timecode(107892, R2997), '01:00:00;00');
  assert.equal(timecode(3600, R5994), '00:01:00;04');
  assert.equal(timecode(215784, R5994), '01:00:00;00');
  // one hour of timecode is one hour of clock, to within a frame
  assert.ok(Math.abs(framesToSeconds(107892, R2997) - 3600) < 1 / 29);
});

test('a timecode that is typed is read back to the same frame', () => {
  for (const rate of RATES) {
    for (const f of [0, 1, 29, 30, 1798, 1799, 1800, 1801, 17981, 17982, 17983, 53999, 107891, 107892, 123456, 999999]) {
      assert.equal(parseTimecode(timecode(f, rate), rate), f, `${f} at ${rateLabel(rate)}`);
    }
  }
  assert.equal(parseTimecode('90', R30), 90);
  assert.equal(parseTimecode('2.5s', R30), 75);
  assert.equal(parseTimecode('1:00', R30), 30, 'seconds and frames');
  assert.equal(parseTimecode('00:01:00;00', R2997), null, 'a timecode that drop-frame counting skips');
  assert.equal(parseTimecode('00:00:00:30', R30), null);
  assert.equal(parseTimecode('nonsense', R30), null);
});

test('frames, seconds and samples agree exactly over long times', () => {
  // ten hours at 29.97: the sample of a frame is right to the sample
  const f = 10 * 107892;
  assert.equal(frameToSample(f, R2997), Math.round((f * 1001 * 48000) / 30000));
  assert.equal(frameToSample(30000, R2997), 1001 * 48000, 'a thousand and one seconds exactly');
  assert.equal(frameToMicros(30000, R2997), 1001e6);
  for (const rate of RATES) for (const n of [0, 1, 2, 999, 100000, 1234567]) {
    assert.equal(secondsToFrame(framesToSeconds(n, rate), rate), n, `frame ${n} at ${rateLabel(rate)} survives the trip through seconds`);
  }
  assert.equal(secondsToFrameCount(10, R2997), 299, '10 seconds hold 299 whole frames at 29.97');
  assert.equal(secondsToFrameCount(10, R30), 300);
});

test('a measured frame rate is matched to the nearest standard one', () => {
  assert.deepEqual(nearestRate(29.97003), { num: 30000, den: 1001 });
  assert.deepEqual(nearestRate(30.0001), { num: 30, den: 1 });
  assert.deepEqual(nearestRate(23.98), { num: 24000, den: 1001 });
  assert.deepEqual(nearestRate(59.9), { num: 60000, den: 1001 });
  assert.equal(rateLabel({ num: 30000, den: 1001 }), '29.97');
});

test('lengths of time are written for people', () => {
  assert.equal(clock(5.25), '0:05.2');
  assert.equal(clock(65), '1:05');
  assert.equal(clock(3725), '1:02:05');
});
