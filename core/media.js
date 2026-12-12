import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import ffmpegStatic from 'ffmpeg-static';
import { outPath, sizeOf } from './util.js';

// inside a packaged app the binaries live outside the asar archive
const unpacked = (p) => p.replace('app.asar' + path.sep, 'app.asar.unpacked' + path.sep);
const FFMPEG = unpacked(ffmpegStatic);

function run(bin, args, { onTime } = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(bin, args, { windowsHide: true });
    let out = '', err = '';
    p.stdout.on('data', (d) => {
      out += d;
      if (onTime) {
        const m = /out_time_(?:us|ms)=(\d+)/g;
        let x, last;
        while ((x = m.exec(String(d)))) last = x[1];
        if (last) onTime(Number(last) / 1e6);
      }
    });
    p.stderr.on('data', (d) => { err = (err + d).slice(-4000); });
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve(out) : reject(new Error(err.trim().split('\n').slice(-3).join('\n') || `exit ${code}`))));
  });
}

const ff = (args, onTime) => run(FFMPEG, ['-hide_banner', '-y', '-progress', 'pipe:1', '-nostats', ...args], { onTime });

/** Reads what ffmpeg prints about a file (it exits with an error because no output is given; that is expected). */
function describe(file) {
  return new Promise((resolve, reject) => {
    const p = spawn(FFMPEG, ['-hide_banner', '-i', file], { windowsHide: true });
    let err = '';
    p.stderr.on('data', (d) => { err += d; });
    p.on('error', reject);
    p.on('close', () => resolve(err));
  });
}

export async function probe(file) {
  const text = await describe(file);
  const d = /Duration: (\d+):(\d+):(\d+(?:\.\d+)?)/.exec(text);
  if (!d && !/Stream #/.test(text)) throw new Error('This file could not be read as video or audio.');
  const streams = text.split('\n').filter((l) => /^\s*Stream #/.test(l));
  const v = streams.find((l) => /: Video: /.test(l) && !/attached pic/.test(l));
  const a = streams.find((l) => /: Audio: /.test(l));
  const dim = v && /, (\d{2,5})x(\d{2,5})[ ,\[]/.exec(v);
  return {
    duration: d ? Number(d[1]) * 3600 + Number(d[2]) * 60 + Number(d[3]) : 0,
    size: sizeOf(file),
    hasVideo: !!v, hasAudio: !!a, audioTracks: streams.filter((l) => /: Audio: /.test(l)).length,
    width: dim ? Number(dim[1]) : undefined, height: dim ? Number(dim[2]) : undefined,
    vcodec: v ? /: Video: (\w+)/.exec(v)[1] : undefined, acodec: a ? /: Audio: (\w+)/.exec(a)[1] : undefined,
    ext: path.extname(file).slice(1).toLowerCase(),
  };
}

/** A PNG picture of the sound, as a data URL, for the trim timeline. */
export async function waveform(file) {
  const tmp = path.join(os.tmpdir(), `neo-wave-${process.pid}-${Date.now()}.png`);
  try {
    await ff(['-i', file, '-filter_complex', 'aformat=channel_layouts=mono,showwavespic=s=1600x160:colors=0x9A9AA0', '-frames:v', '1', tmp]);
    return 'data:image/png;base64,' + fs.readFileSync(tmp).toString('base64');
  } catch {
    return null;
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

// ---------- compress video ----------

const LEVELS = [
  { crf: 23, maxH: 0, ab: '160k' },
  { crf: 28, maxH: 1080, ab: '128k' },
  { crf: 33, maxH: 720, ab: '96k' },
];
const scaleArg = (maxH) => (maxH ? ['-vf', `scale=-2:'min(${maxH},ih)'`] : []);

/** level: 1 light, 2 balanced, 3 strong; or targetMB to fit a size. Output is MP4 (H.264 + AAC). */
export async function compressVideo({ file, level = 2, targetMB }, onProgress = () => {}) {
  const meta = await probe(file);
  if (!meta.hasVideo) throw new Error('This file has no video in it.');
  const out = outPath(file, ' (compressed)', '.mp4');
  const before = meta.size;
  let warning = null;
  const audio = meta.hasAudio ? ['-c:a', 'aac'] : ['-an'];

  if (targetMB) {
    const totalKbps = (targetMB * 8 * 1024 * 0.97) / meta.duration;
    const aKbps = meta.hasAudio ? (totalKbps > 700 ? 128 : totalKbps > 250 ? 64 : 32) : 0;
    let vKbps = Math.floor(totalKbps - aKbps);
    if (vKbps < 60) { vKbps = 60; warning = `Could not reach ${targetMB} MB for a video this long. This is the smallest version.`; }
    const maxH = vKbps < 350 ? 360 : vKbps < 900 ? 480 : vKbps < 2200 ? 720 : 1080;
    const limit = targetMB * 1024 * 1024;
    // one pass at a fixed bitrate; if it lands over the limit, try again a little lower
    for (let attempt = 0; attempt < 3; attempt++) {
      await ff(['-i', file, ...scaleArg(maxH), '-c:v', 'libx264', '-preset', 'medium', '-b:v', `${vKbps}k`, '-maxrate', `${Math.round(vKbps * 1.2)}k`, '-bufsize', `${vKbps * 2}k`, '-pix_fmt', 'yuv420p',
        ...(meta.hasAudio ? ['-c:a', 'aac', '-b:a', `${aKbps}k`] : ['-an']), '-movflags', '+faststart', out], (t) => onProgress(t / meta.duration));
      const got = sizeOf(out);
      if (got <= limit || vKbps <= 60) break;
      vKbps = Math.max(60, Math.floor(vKbps * (limit / got) * 0.95));
    }
    const after = sizeOf(out);
    if (!warning && after > limit) warning = `Could not reach ${targetMB} MB. This is the smallest version.`;
    return { outputs: [out], before, after, warning };
  }

  const L = LEVELS[level - 1];
  await ff(['-i', file, ...scaleArg(L.maxH), '-c:v', 'libx264', '-preset', 'medium', '-crf', String(L.crf), '-pix_fmt', 'yuv420p', ...audio, ...(meta.hasAudio ? ['-b:a', L.ab] : []), '-movflags', '+faststart', out], (t) => onProgress(t / meta.duration));
  const after = sizeOf(out);
  if (after >= before) warning = 'The compressed video is not smaller than the original. Try a stronger setting.';
  return { outputs: [out], before, after, warning };
}

// ---------- trim (video and audio) ----------

/** parts: [{ start, end }] in seconds. Each part becomes its own file. Video is re-encoded so cuts land exactly. */
export async function trim({ file, parts }, onProgress = () => {}) {
  const meta = await probe(file);
  const keep = ['mp4', 'mkv', 'mov', 'm4v', 'm4a', 'mp3', 'wav', 'aac', 'flac', 'ogg'];
  const ext = keep.includes(meta.ext) ? '.' + meta.ext : meta.hasVideo ? '.mp4' : '.m4a';
  const total = parts.reduce((s, p) => s + (p.end - p.start), 0) || 1;
  let done = 0;
  const outputs = [];
  for (const [k, p] of parts.entries()) {
    const len = p.end - p.start;
    const out = outPath(file, ` (part ${p.index ?? k + 1})`, ext);
    const codec = meta.hasVideo
      ? ['-c:v', 'libx264', '-preset', 'fast', '-crf', '18', '-pix_fmt', 'yuv420p', ...(meta.hasAudio ? ['-c:a', 'aac', '-b:a', '192k'] : ['-an'])]
      : ext === '.wav' ? [] : ['-c:a', 'copy'];
    await ff(['-ss', String(p.start), '-i', file, '-t', String(len), ...codec, '-map_metadata', '0', out], (t) => onProgress((done + Math.min(t, len)) / total));
    done += len;
    outputs.push(out);
  }
  return { outputs };
}

// ---------- convert ----------

/** to: 'mp4' | 'mkv' | 'm4a'. Copies the streams when the format allows, otherwise re-encodes. */
export async function convert({ file, to }, onProgress = () => {}) {
  const meta = await probe(file);
  if (meta.ext === to) throw new Error(`This file is already ${to.toUpperCase()}.`);
  const out = outPath(file, '', '.' + to);
  const prog = (t) => onProgress(t / (meta.duration || 1));
  // a failed run must not leave a half-written file beside the original
  const save = (args) => ff(args, prog).catch((e) => { fs.rmSync(out, { force: true }); throw e; });
  if (to === 'mp3') {
    if (!meta.hasAudio) throw new Error('This video has no sound, so there is nothing to save as MP3.');
    // first sound track only; this also leaves out pictures, subtitles and attached fonts
    await save(['-i', file, '-map', '0:a:0', '-c:a', 'libmp3lame', '-b:a', '192k', '-map_metadata', '0', '-id3v2_version', '3', out]);
    return { outputs: [out], warning: meta.audioTracks > 1 ? `This file has ${meta.audioTracks} sound tracks. Only the first one was saved.` : null };
  }
  if (to === 'm4a') {
    if (!meta.hasAudio) throw new Error('This file has no sound to save.');
    const a = meta.acodec === 'aac' ? ['-c:a', 'copy'] : ['-c:a', 'aac', '-b:a', '192k'];
    await save(['-i', file, '-vn', ...a, out]);
    return { outputs: [out] };
  }
  const flags = to === 'mp4' ? ['-movflags', '+faststart'] : [];
  try {
    await ff(['-i', file, '-map', '0:v?', '-map', '0:a?', '-c', 'copy', ...flags, out], prog);
  } catch {
    fs.rmSync(out, { force: true });
    await ff(['-i', file, '-map', '0:v?', '-map', '0:a?', '-c:v', 'libx264', '-preset', 'medium', '-crf', '20', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k', ...flags, out], prog);
  }
  return { outputs: [out] };
}
