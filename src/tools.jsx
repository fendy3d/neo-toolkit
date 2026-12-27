import React, { useEffect, useMemo, useRef, useState } from 'react';
import { neo, fmtSize, fmtTime, useFiles, Drop, FileRows, useJob, RunArea, SortGrid, moved, useThumbs } from './shared.jsx';

// ---------- shared option blocks ----------

const LEVELS = [
  ['Light', 'Smallest saving, looks the same as the original.'],
  ['Balanced', 'Good saving with no visible loss for most files.'],
  ['Strong', 'Biggest saving. Pictures and video may look softer.'],
];

function SizeOptions({ opt, set, unit, hint }) {
  return (
    <>
      <div className="seg">
        <button aria-pressed={opt.mode === 'level'} onClick={() => set({ mode: 'level' })}>By strength</button>
        <button aria-pressed={opt.mode === 'target'} onClick={() => set({ mode: 'target' })}>To a target size</button>
      </div>
      {opt.mode === 'level' ? (
        <div className="field">
          <label htmlFor="level" className="row"><span className="grow">Compression</span><span>{LEVELS[opt.level - 1][0]}</span></label>
          <input id="level" type="range" min="1" max="3" step="1" value={opt.level} onChange={(e) => set({ level: Number(e.target.value) })} />
          <p className="muted">{LEVELS[opt.level - 1][1]}</p>
        </div>
      ) : (
        <div className="field">
          <label htmlFor="target">Make each file no larger than</label>
          <div className="row">
            <input id="target" className="input grow" inputMode="numeric" placeholder={hint} value={opt.target} onChange={(e) => set({ target: e.target.value.replace(/[^0-9.]/g, '') })} />
            <b>{unit}</b>
          </div>
          <p className="muted">Quality is lowered step by step until the file fits. If it cannot fit, you get the smallest version and a warning.</p>
        </div>
      )}
    </>
  );
}

const useOpt = (init) => {
  const [opt, setOpt] = useState(init);
  return [opt, (patch) => setOpt((o) => ({ ...o, ...patch }))];
};
const sizeArgs = (opt) => (opt.mode === 'target' ? { target: Number(opt.target) } : { level: opt.level });
const sizeReady = (opt) => opt.mode === 'level' || Number(opt.target) > 0;

// ---------- compress (PDF, video, images) ----------

export function Compress({ tool, kind, drop, action, unit, hint }) {
  const files = useFiles(kind);
  const job = useJob();
  const [opt, set] = useOpt({ mode: 'level', level: 2, target: '' });
  return (
    <div className="cols">
      <section className="work">
        <Drop files={files} text={drop} />
        <FileRows files={files} />
      </section>
      <aside className="side">
        <SizeOptions opt={opt} set={set} unit={unit} hint={hint} />
        <RunArea job={job} label={action} disabled={!files.files.length || !sizeReady(opt)} onRun={() => job.run(tool, { files: files.files.map((f) => f.path), ...sizeArgs(opt) })} />
      </aside>
    </div>
  );
}

// ---------- unlock ----------

export function Unlock() {
  const files = useFiles('pdf');
  const job = useJob();
  const [password, setPassword] = useState('');
  return (
    <div className="cols">
      <section className="work">
        <Drop files={files} text="Drop locked PDFs here" />
        <FileRows files={files} />
      </section>
      <aside className="side">
        <div className="field">
          <label htmlFor="pw">Password, if the PDF asks for one to open</label>
          <input id="pw" className="input" type="password" value={password} onChange={(e) => setPassword(e.target.value)} />
          <p className="muted">Removes printing, copying and editing locks. Nothing leaves this computer.</p>
        </div>
        <RunArea job={job} label="Unlock PDF" disabled={!files.files.length} onRun={() => job.run('pdf-unlock', { files: files.files.map((f) => f.path), password })} />
      </aside>
    </div>
  );
}

// ---------- PDF <-> JPG ----------

export function PdfJpg() {
  const [dir, setDir] = useState('pdf2jpg');
  const pdfs = useFiles('pdf');
  const imgs = useFiles('jpg');
  const job = useJob();
  const files = dir === 'pdf2jpg' ? pdfs : imgs;
  return (
    <div className="cols">
      <section className="work">
        <Drop files={files} text={dir === 'pdf2jpg' ? 'Drop PDFs here' : 'Drop JPG or PNG pictures here'} />
        {dir === 'pdf2jpg' ? <FileRows files={files} /> : (
          <>
            <SortGrid items={imgs.files} keyOf={(f) => f.path} onReorder={(a, b) => imgs.setFiles(moved(imgs.files, a, b))}
              render={(f, pos) => (
                <>
                  <span className="thumb"><img alt="" src={'file://' + encodeURI(f.path.replace(/\\/g, '/')).replace(/^([^/])/, '/$1')} /><span className="badge">{pos + 1}</span></span>
                  <span className="name">{f.name}</span>
                  <button className="x" aria-label={'Remove ' + f.name} onClick={() => imgs.remove(f.path)}>×</button>
                </>
              )} />
            {imgs.files.length > 1 && <p className="muted">Drag the pictures into the order you want the pages in.</p>}
          </>
        )}
      </section>
      <aside className="side">
        <div className="seg">
          <button aria-pressed={dir === 'pdf2jpg'} onClick={() => { setDir('pdf2jpg'); job.reset(); }}>PDF to JPG</button>
          <button aria-pressed={dir === 'jpg2pdf'} onClick={() => { setDir('jpg2pdf'); job.reset(); }}>JPG to PDF</button>
        </div>
        <p className="muted">{dir === 'pdf2jpg' ? 'Each page becomes one JPG, saved together in a folder.' : 'Each picture becomes one page of a single PDF, in the order shown.'}</p>
        <RunArea job={job} label="Convert" disabled={!files.files.length} onRun={() => job.run('pdf-jpg', { dir, files: files.files.map((f) => f.path) })} />
      </aside>
    </div>
  );
}

// ---------- convert video ----------

export function Convert() {
  const files = useFiles('convert');
  const job = useJob();
  const [to, setTo] = useState('mp4');
  const present = [...new Set(files.files.map((f) => f.ext))];
  // a format every chosen file is already in is not offered
  const options = ['mp4', 'mkv', 'mp3', 'm4a'].filter((f) => !(present.length === 1 && present[0] === f));
  const target = options.includes(to) ? to : options[0];
  const todo = files.files.filter((f) => f.ext !== target);
  return (
    <div className="cols">
      <section className="work">
        <Drop files={files} text="Drop videos or M4A files here" />
        <FileRows files={files} meta={(f) => f.ext.toUpperCase() + ' · ' + fmtSize(f.size)} />
      </section>
      <aside className="side">
        <div className="field">
          <div className="row label"><span className="grow">Convert to</span>{present.length === 1 && <span className="muted">{files.files.length > 1 ? 'These files are' : 'This file is'} already {present[0].toUpperCase()}</span>}</div>
          <div className="pills">{options.map((f) => <button key={f} aria-pressed={target === f} onClick={() => setTo(f)}>{f.toUpperCase()}</button>)}</div>
          <p className="muted">{target === 'mp3' ? 'MP3 keeps the sound only, without the picture. It plays on almost any phone, computer or speaker.' : target === 'm4a' ? 'M4A keeps the sound only, without the picture.' : 'Picture and sound are kept as they are where the format allows, so this is fast.'}</p>
          {todo.length < files.files.length && <p className="muted">Files already in {target.toUpperCase()} are skipped.</p>}
        </div>
        <RunArea job={job} label={'Convert to ' + target.toUpperCase()} disabled={!todo.length} onRun={() => job.run('vid-convert', { files: todo.map((f) => f.path), to: target })} />
      </aside>
    </div>
  );
}

// ---------- combine ----------

function FirstPage({ file }) {
  const t = useThumbs(file, [1]);
  return t[1] ? <img alt="" src={t[1]} /> : null;
}

export function Combine() {
  const files = useFiles('pdf');
  const job = useJob();
  const [sel, setSel] = useState(0);
  const [pages, setPages] = useState({});
  useEffect(() => {
    files.files.forEach((f) => { if (!(f.path in pages)) neo.pdfInfo(f.path).then((i) => setPages((p) => ({ ...p, [f.path]: i }))); });
  }, [files.files]);
  const locked = files.files.some((f) => pages[f.path]?.locked);
  const go = (d) => { const j = sel + d; if (j < 0 || j >= files.files.length) return; files.setFiles(moved(files.files, sel, j)); setSel(j); };
  return (
    <div className="stack">
      <Drop files={files} text="Drop PDFs here" slim={files.files.length > 0} />
      <SortGrid items={files.files} keyOf={(f) => f.path} selected={sel} onSelect={setSel}
        onReorder={(a, b) => { files.setFiles(moved(files.files, a, b)); setSel(b); }}
        render={(f, pos) => (
          <>
            <span className="thumb"><FirstPage file={f.path} /><span className="badge">{pos + 1}</span></span>
            <span className="name" title={f.name}>{f.name}</span>
            <span className="muted small">{pages[f.path]?.locked ? 'Locked: unlock it first' : pages[f.path] ? pages[f.path].pages + (pages[f.path].pages === 1 ? ' page' : ' pages') : ' '}</span>
            <button className="x" aria-label={'Remove ' + f.name} onClick={() => files.remove(f.path)}>×</button>
          </>
        )} />
      {files.files.length > 0 && (
        <>
          <div className="row">
            <button className="btn" onClick={() => go(-1)}>Move earlier</button>
            <button className="btn" onClick={() => go(1)}>Move later</button>
            <span className="muted">Drag a card to a new place, or select it and use the buttons. The number is its place in the combined PDF.</span>
          </div>
          <div className="side" style={{ flex: 'none', maxWidth: 420 }}>
            <RunArea job={job} label="Combine into one PDF" disabled={files.files.length < 2 || locked} onRun={() => job.run('pdf-combine', { files: files.files.map((f) => f.path) })} />
          </div>
        </>
      )}
    </div>
  );
}

// ---------- split ----------

const PIECE = [['#C2410C', '#FBE4D8'], ['#2F5BEA', '#DFE7FD'], ['#0F766E', '#D5EFEB'], ['#7C3AED', '#EBE1FD'], ['#8A5A00', '#F6E7C4'], ['#BE185D', '#FBDDEA'], ['#3F6212', '#E3EFCF'], ['#1A1A1E', '#E4E4E0']];
const evenEnds = (total, k) => Array.from({ length: k - 1 }, (_, i) => String(Math.max(i + 1, Math.round(total * (i + 1) / k))));

export function Split() {
  const files = useFiles('pdf', true);
  const job = useJob();
  const file = files.files[0];
  const [info, setInfo] = useState(null);
  const [count, setCount] = useState(2);
  const [ends, setEnds] = useState([]);
  useEffect(() => {
    setInfo(null); job.reset();
    if (file) neo.pdfInfo(file.path).then((i) => { setInfo(i); const c = Math.min(2, Math.max(1, i.pages)); setCount(c); setEnds(evenEnds(i.pages, c)); });
  }, [file?.path]);
  const total = info?.pages ?? 0;
  const maxCount = Math.min(PIECE.length, total);
  const setN = (n) => { if (n < 2 || n > maxCount) return; setCount(n); setEnds(evenEnds(total, n)); };

  let start = 1, ok = total >= 2;
  const pieces = Array.from({ length: count }, (_, i) => {
    const last = i === count - 1;
    const end = last ? total : parseInt(ends[i], 10);
    const valid = !Number.isNaN(start) && !Number.isNaN(end) && end >= start && end <= total && (last || end < total);
    if (!valid) ok = false;
    const p = { i, start, end, valid, last };
    start = Number.isNaN(end) ? NaN : end + 1;
    return p;
  });
  const need = ok ? [...new Set(pieces.flatMap((p) => [p.start, p.end]))] : [];
  const thumbs = useThumbs(file?.path, need, 200);

  return (
    <div className="stack">
      <Drop files={files} text={file ? 'Choose a different PDF' : 'Drop a PDF here'} slim={!!file} />
      {info?.locked && <div className="result bad">This PDF is locked. Use Unlock first, then split the unlocked copy.</div>}
      {info && !info.locked && total < 2 && <div className="result bad">This PDF has only one page, so there is nothing to split.</div>}
      {info && !info.locked && total >= 2 && (
        <>
          <div className="side" style={{ flex: 'none' }}>
            <div className="row" style={{ gap: 16 }}>
              <b>How many PDFs do you want?</b>
              <div className="stepper">
                <button aria-label="One fewer PDF" onClick={() => setN(count - 1)}>−</button>
                <b aria-live="polite">{count}</b>
                <button aria-label="One more PDF" onClick={() => setN(count + 1)}>+</button>
              </div>
            </div>
            <div className="pieces">
              {pieces.map((p) => (
                <div className="piece" key={p.i}>
                  <div className="piece-head"><i style={{ background: PIECE[p.i][0] }} /><span className="grow">PDF {p.i + 1}</span><span className="muted">{p.valid ? `${p.end - p.start + 1} ${p.end === p.start ? 'page' : 'pages'}` : ''}</span></div>
                  <div className="row">
                    <span>Page</span><span className="page-end">{Number.isNaN(p.start) ? '?' : p.start}</span><span>to</span>
                    {p.last ? <span className="page-end">{total} (last page)</span> : (
                      <input className="input" style={{ width: 72, textAlign: 'center' }} inputMode="numeric" aria-label={`Last page of PDF ${p.i + 1}`} value={ends[p.i] ?? ''}
                        onChange={(e) => { const a = ends.slice(); a[p.i] = e.target.value.replace(/[^0-9]/g, ''); setEnds(a); }} />
                    )}
                  </div>
                </div>
              ))}
            </div>
            {!ok && <p role="alert" style={{ color: 'var(--danger)', fontWeight: 500, fontSize: 13 }}>Check the page numbers. Each PDF needs at least one page, and the numbers must go up.</p>}
            <RunArea job={job} label={`Split into ${count} PDFs`} disabled={!ok} onRun={() => job.run('pdf-split', { file: file.path, ends: pieces.slice(0, -1).map((p) => p.end) })} />
          </div>
          <div className="row"><b className="grow">Preview</b><span className="muted">{file.name}, {total} pages</span></div>
          <div className="preview" role="region" aria-label="Split preview" tabIndex={0}>
            {pieces.filter((p) => p.valid).map((p) => {
              const gap = p.end - p.start - 1;
              const T = ({ n }) => (
                <div className="pv-thumb"><span className="thumb" style={{ borderColor: PIECE[p.i][0], background: PIECE[p.i][1] }}>{thumbs[n] && <img alt="" src={thumbs[n]} />}</span>Page {n}</div>
              );
              return (
                <div key={p.i} className="stack" style={{ gap: 8 }}>
                  <b style={{ color: PIECE[p.i][0], fontSize: 13 }}>PDF {p.i + 1}</b>
                  <div className="pv-row">
                    <T n={p.start} />
                    {gap > 0 && <span className="muted small" style={{ paddingBottom: 22 }}>{gap} {gap === 1 ? 'page' : 'pages'} between</span>}
                    {gap >= 0 && <T n={p.end} />}
                  </div>
                </div>
              );
            })}
          </div>
          <p className="muted">The preview shows the first and last page of each PDF. Each PDF starts on the page after the previous one ends, so no page is missed or repeated.</p>
        </>
      )}
    </div>
  );
}

// ---------- rearrange pages ----------

export function Pages() {
  const files = useFiles('pdf', true);
  const job = useJob();
  const file = files.files[0];
  const [info, setInfo] = useState(null);
  const [order, setOrder] = useState([]); // [{ page, rotate }]
  const [sel, setSel] = useState(0);
  useEffect(() => {
    setInfo(null); setOrder([]); setSel(0); job.reset();
    if (file) neo.pdfInfo(file.path).then((i) => { setInfo(i); setOrder(Array.from({ length: i.pages }, (_, k) => ({ page: k + 1, rotate: 0 }))); });
  }, [file?.path]);
  const all = useMemo(() => Array.from({ length: info?.pages ?? 0 }, (_, k) => k + 1), [info]);
  const thumbs = useThumbs(file?.path, info?.locked ? [] : all, 220);
  const go = (d) => { const j = sel + d; if (j < 0 || j >= order.length) return; setOrder(moved(order, sel, j)); setSel(j); };
  const rotate = () => setOrder(order.map((p, i) => (i === sel ? { ...p, rotate: (p.rotate + 90) % 360 } : p)));
  const remove = () => { if (order.length < 2) return; setOrder(order.filter((_, i) => i !== sel)); setSel(Math.min(sel, order.length - 2)); };
  return (
    <div className="stack">
      <Drop files={files} text={file ? 'Choose a different PDF' : 'Drop a PDF here'} slim={!!file} />
      {info?.locked && <div className="result bad">This PDF is locked. Use Unlock first, then rearrange the unlocked copy.</div>}
      {info && !info.locked && (
        <>
          <div className="row">
            <button className="btn" onClick={() => go(-1)}>Move earlier</button>
            <button className="btn" onClick={() => go(1)}>Move later</button>
            <button className="btn" onClick={rotate}>Rotate</button>
            <button className="btn" onClick={remove} disabled={order.length < 2}>Remove page</button>
            <span className="muted">Drag pages into a new order, or select one and use the buttons.</span>
          </div>
          <SortGrid items={order} keyOf={(p) => p.page} selected={sel} onSelect={setSel}
            onReorder={(a, b) => { setOrder(moved(order, a, b)); setSel(b); }}
            render={(p, pos) => (
              <>
                <span className="thumb">{thumbs[p.page] && <img alt="" src={thumbs[p.page]} style={{ transform: `rotate(${p.rotate}deg)` }} />}<span className="badge" style={{ background: 'var(--ink)' }}>{pos + 1}</span></span>
                <span className="name" style={{ textAlign: 'center' }}>Page {p.page}</span>
              </>
            )} />
          <div className="side" style={{ flex: 'none', maxWidth: 420 }}>
            <RunArea job={job} label="Save new PDF" disabled={!order.length} onRun={() => job.run('pdf-pages', { file: file.path, pages: order })} />
          </div>
        </>
      )}
    </div>
  );
}

// ---------- trim (video and audio) ----------

const BladeIcon = () => (
  <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M3 9l2-2h14l2 2v6l-2 2H5l-2-2zM8 12h8M12 10v4" /></svg>
);

export function Trim({ kind }) {
  const files = useFiles(kind, true);
  const job = useJob();
  const file = files.files[0];
  const [meta, setMeta] = useState(null);
  const [wave, setWave] = useState(null);
  const [cuts, setCuts] = useState([]);
  const [off, setOff] = useState({});
  const [blade, setBlade] = useState(false);
  const [hover, setHover] = useState(null);
  const [now, setNow] = useState(0);
  const [noPreview, setNoPreview] = useState(false);
  const player = useRef(null);
  const wasPlaying = useRef(false);

  useEffect(() => {
    setMeta(null); setWave(null); setCuts([]); setOff({}); setHover(null); setNow(0); setNoPreview(false); job.reset();
    if (!file) return;
    let dead = false;
    neo.probe(file.path).then((m) => { if (!dead) setMeta(m); });
    neo.waveform(file.path).then((w) => { if (!dead) setWave(w); });
    return () => { dead = true; };
  }, [file?.path]);

  const dur = meta?.duration || 0;
  const frac = (e) => { const r = e.currentTarget.getBoundingClientRect(); return Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)); };
  const seek = (t) => { if (player.current) { try { player.current.currentTime = t; } catch { /* not seekable yet */ } } setNow(t); };

  const sorted = cuts.slice().sort((a, b) => a - b);
  const bounds = [0, ...sorted, dur];
  const parts = bounds.slice(0, -1).map((a, i) => ({ index: i + 1, start: a, end: bounds[i + 1], on: !off[i] }));
  const chosen = parts.filter((p) => p.on);

  const onMove = (e) => {
    if (!blade) return;
    const f = frac(e);
    if (hover == null && player.current) { wasPlaying.current = !player.current.paused; player.current.pause(); }
    setHover(f);
    seek(f * dur); // the preview follows the blade
  };
  const onLeave = () => { if (hover != null) { setHover(null); if (wasPlaying.current) player.current?.play(); } };
  const onClick = (e) => {
    const t = frac(e) * dur;
    if (!blade) { seek(t); return; }
    if (t < 0.05 || t > dur - 0.05 || cuts.some((c) => Math.abs(c - t) < 0.05)) return;
    setCuts([...cuts, t]); setOff({}); job.reset();
  };
  const Player = meta?.hasVideo ? 'video' : 'audio';

  return (
    <div className="stack">
      <Drop files={files} text={file ? 'Choose a different file' : kind === 'video' ? 'Drop a video here' : 'Drop an audio file here'} slim={!!file} />
      {meta && dur > 0 && (
        <div className="cols">
          <section className="work">
            {!noPreview && <Player key={meta.url} ref={player} className="player" src={meta.url} controls onTimeUpdate={(e) => setNow(e.currentTarget.currentTime)} onError={() => setNoPreview(true)} />}
            {noPreview && <div className="result warn">This file cannot be played inside the app, but you can still cut it: use the timeline and the times shown.</div>}
            <div className="row"><b className="grow">{file.name}</b><span className="muted">{fmtTime(hover != null ? hover * dur : now)} / {fmtTime(dur)}</span></div>
            <div className={'timeline' + (blade ? ' blade' : '')} style={wave ? { backgroundImage: `url(${wave})` } : undefined} onPointerMove={onMove} onPointerLeave={onLeave} onClick={onClick}>
              <div className="segs">
                {parts.map((p, i) => (
                  <button key={i} style={{ flex: `${Math.max(0.001, p.end - p.start)} 1 0` }} aria-pressed={p.on} aria-label={`Part ${p.index}, ${p.on ? 'included' : 'left out'}`}
                    onClick={(e) => { if (!blade) { e.stopPropagation(); setOff({ ...off, [i]: p.on }); } }}>{p.index}</button>
                ))}
              </div>
              <div className="playhead" style={{ left: (now / dur) * 100 + '%' }} />
              {sorted.map((c) => (
                <div className="cut" key={c} style={{ left: (c / dur) * 100 + '%' }}>
                  <i />
                  <button aria-label={'Remove cut at ' + fmtTime(c)} onClick={(e) => { e.stopPropagation(); setCuts(cuts.filter((x) => x !== c)); setOff({}); job.reset(); }}>×</button>
                </div>
              ))}
              {blade && hover != null && <div className="hoverline" style={{ left: hover * 100 + '%' }} />}
            </div>
            <div className="row">
              <button className="btn strong dark" aria-pressed={blade} onClick={() => { setBlade(!blade); setHover(null); }}><BladeIcon />{blade ? 'Blade on' : 'Blade'}</button>
              <button className="btn" disabled={!cuts.length} onClick={() => { setCuts([]); setOff({}); }}>Remove all cuts</button>
            </div>
            <p className="muted">Turn on the blade and move it along the timeline: the preview follows as you move. Click to cut there. Hover a cut mark and press its red x to remove it. With the blade off, click a part to leave it out.</p>
          </section>
          <aside className="side">
            <b style={{ fontSize: 13 }}>Parts to export</b>
            {parts.map((p, i) => (
              <label className="part" key={i}>
                <input type="checkbox" checked={p.on} onChange={() => setOff({ ...off, [i]: p.on })} />
                <b>Part {p.index}</b>
                <span className="muted">{fmtTime(p.start)} to {fmtTime(p.end)}</span>
              </label>
            ))}
            <RunArea job={job} label={chosen.length === 0 ? 'Tick a part to export' : chosen.length === 1 ? 'Export 1 file' : `Export ${chosen.length} files`} disabled={!chosen.length}
              onRun={() => job.run('trim', { file: file.path, parts: chosen.map(({ index, start, end }) => ({ index, start, end })) })} />
          </aside>
        </div>
      )}
    </div>
  );
}
