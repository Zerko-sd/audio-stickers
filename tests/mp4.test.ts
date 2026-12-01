// Checks the MP4 reader against ffprobe on a progressive and a fragmented file made by ffmpeg.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {readAvcTrack} from '../lib/sticker/mp4.ts';

const dir = mkdtempSync(join(tmpdir(), 'audio-stickers-'));
const make = (name: string, extra: string[]) => {
  const file = join(dir, name);
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=320x240:rate=25:duration=4',
    '-c:v', 'libx264', '-g', '25', '-bf', '2', ...extra, file]);
  return file;
};
const probe = (file: string) => execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v', '-show_entries',
  'packet=pts_time,flags', '-of', 'csv=p=0', file]).toString().trim().split(/\r?\n/).map(line => {
  const [time, flags] = line.split(',');
  return {time: Number(time), key: flags.startsWith('K')};
});

for (const [name, extra] of [
  ['progressive.mp4', []],
  ['fragmented.mp4', ['-movflags', 'frag_keyframe+empty_moov+default_base_moof']]
] as const) {
  test(`reads ${name} like ffprobe`, () => {
    const file = make(name, [...extra]);
    const bytes = readFileSync(file);
    const track = readAvcTrack(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length));
    assert.ok(track, 'track parsed');
    const expected = probe(file);
    assert.equal(track.samples.length, expected.length);
    assert.deepEqual(track.samples.map(s => s.key), expected.map(p => p.key));
    const times = track.samples.map(s => s.timestamp / 1e6).sort((a, b) => a - b);
    const want = expected.map(p => p.time).sort((a, b) => a - b);
    times.forEach((t, i) => assert.ok(Math.abs(t - want[i]) < 0.002, `pts ${i}: ${t} vs ${want[i]}`));
    assert.match(track.config.codec, /^avc1\.[0-9a-f]{6}$/);
  });
}
