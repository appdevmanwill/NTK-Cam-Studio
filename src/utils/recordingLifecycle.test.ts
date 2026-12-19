import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRecordingBuffer, selectUnmutedAudioFallback } from './recordingLifecycle.ts';
test('audio fallback prefers the microphone and can retain system audio alone', () => {
  assert.deepEqual(selectUnmutedAudioFallback('mic', 'sys'), {source: 'microphone', track: 'mic'});
  assert.deepEqual(selectUnmutedAudioFallback(undefined, 'sys'), {source: 'computer audio', track: 'sys'});
  assert.equal(selectUnmutedAudioFallback(undefined, undefined), undefined);
});
test('encoder failure discards buffered data and ignores subsequent data and stop', () => {
  const recording = createRecordingBuffer();
  recording.add(new Blob(['old']));
  recording.discard();
  recording.add(new Blob(['late']));
  assert.equal(recording.finish('video/webm'), null);
});
test('empty recordings cannot produce a take; each take can finish once', async () => {
  const empty = createRecordingBuffer();
  empty.add(new Blob());
  assert.equal(empty.finish('video/webm'), null);
  const recording = createRecordingBuffer();
  recording.add(new Blob(['sample']));
  const output = recording.finish('video/webm');
  assert.equal(await output?.text(), 'sample');
  assert.equal(output?.type, 'video/webm');
  recording.add(new Blob(['late']));
  assert.equal(recording.finish('video/webm'), null);
});