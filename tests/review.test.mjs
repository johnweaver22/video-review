import test from 'node:test';
import assert from 'node:assert/strict';
import { FrameTable, formatTime, VideoStopwatch } from '../docs/core.v1.mjs';
import { readMovieFrames } from '../docs/frames.v1.mjs';

test('stopwatch measures video time through slow motion, pause and scrub', () => {
  const clock = new VideoStopwatch();
  clock.toggle(12);
  assert.equal(clock.read(13), 1);
  assert.equal(clock.read(13), 1);
  assert.equal(clock.read(12.25), 0.25);
  assert.equal(clock.read(11), 0);
  clock.toggle(14.5);
  assert.equal(clock.read(30), 2.5);
  clock.toggle(40);
  assert.equal(clock.read(40.5), 3);
  clock.reset();
  assert.equal(clock.read(100), 0);
  assert.equal(clock.running, false);
});

test('frame stepping uses actual presentation times in variable rate footage', () => {
  const frames = new FrameTable(new Float64Array([0, 0.008333333, 0.016666667, 0.05, 0.08]));
  assert.equal(frames.atOrBefore(0.049), 0.016666667);
  assert.equal(frames.step(0.016666667, 1), 0.05);
  assert.equal(frames.step(0.05, -1), 0.016666667);
  assert.equal(frames.step(0, -1), 0);
  assert.equal(frames.step(0.08, 1), 0.08);
  assert.equal(formatTime(59.999), '01:00.00');
  assert.equal(formatTime(1 / 120 * 6), '00:00.05');
});

function u32(value) { const data = Buffer.alloc(4); data.writeUInt32BE(value); return data; }
function i32(value) { const data = Buffer.alloc(4); data.writeInt32BE(value); return data; }
function u16(value) { const data = Buffer.alloc(2); data.writeUInt16BE(value); return data; }
function box(type, ...payload) {
  const body = Buffer.concat(payload);
  return Buffer.concat([u32(body.length + 8), Buffer.from(type), body]);
}
function fullBox(type, ...payload) { return box(type, u32(0), ...payload); }
function movie({ durations = [[4, 10]], offsets = null, edits = null } = {}) {
  const sampleTables = [fullBox('stts', u32(durations.length), ...durations.flatMap(run => run.map(u32)))];
  if (offsets) sampleTables.push(fullBox('ctts', u32(offsets.length), ...offsets.flatMap(run => run.map(u32))));
  const media = box('mdia',
    fullBox('mdhd', u32(0), u32(0), u32(1000)),
    fullBox('hdlr', u32(0), Buffer.from('vide')),
    box('minf', box('stbl', ...sampleTables)));
  const editBox = edits ? box('edts', fullBox('elst', u32(edits.length), ...edits.flatMap(edit =>
    [u32(edit.duration), i32(edit.media), u16(edit.integer ?? 1), u16(edit.fraction ?? 0)]))) : Buffer.alloc(0);
  const metadata = box('moov', fullBox('mvhd', u32(0), u32(0), u32(1000)), box('trak', media, editBox));
  return new Blob([box('ftyp', Buffer.from('isom0000')), box('mdat', Buffer.alloc(10)), metadata]);
}

test('MP4 parser reads source timing without decoding or copying the video payload', async () => {
  const result = await readMovieFrames(movie({ durations: [[2, 10], [2, 20]] }));
  assert.deepEqual([...result.times], [0, 0.01, 0.02, 0.04]);
  assert.equal(result.variable, true);
});

test('MP4 composition timestamps and trim edits map to the playback timeline', async () => {
  const result = await readMovieFrames(movie({
    offsets: [[1, 20], [1, 0], [2, 10]],
    edits: [{ duration: 30, media: 10 }]
  }));
  assert.equal(result.times.length, 3);
  result.times.forEach((time, index) => assert.ok(Math.abs(time - index * 0.01) < 1e-9));
});

test('empty lead-in and slow motion edits preserve media time for the stopwatch', async () => {
  const result = await readMovieFrames(movie({
    edits: [
      { duration: 100, media: -1 },
      { duration: 80, media: 0, integer: 0, fraction: 32768 }
    ]
  }));
  result.times.forEach((time, index) => assert.ok(Math.abs(time - (0.1 + index * 0.02)) < 1e-9));
  assert.equal(result.variable, true);
});

test('unsupported and malformed media fall back without guessing a frame rate', async () => {
  await assert.rejects(readMovieFrames(new Blob([Buffer.from('not a video')])));
  await assert.rejects(readMovieFrames(movie({ durations: [[3000000, 10]] })));
});
