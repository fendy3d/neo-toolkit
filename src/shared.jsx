import React, { useEffect, useRef, useState } from 'react';

export const neo = window.neo;

export const fmtSize = (b) => (b >= 1024 * 1024 ? (b / 1024 / 1024).toFixed(b >= 10 * 1024 * 1024 ? 0 : 1) + ' MB' : Math.max(1, Math.round(b / 1024)) + ' KB');
export const fmtTime = (s) => {
  const t = Math.max(0, s);
  const m = Math.floor(t / 60), sec = t - m * 60;
  return m + ':' + (sec < 10 ? '0' : '') + sec.toFixed(1);
};

/** Files chosen for a tool. `kind` picks the allowed types; single keeps only the latest file. */
export function useFiles(kind, single = false) {
  const [files, setFiles] = useState([]);
  const add = async (paths) => {
    const exts = await neo.exts(kind);
    const ok = paths.filter((p) => exts.includes(p.split('.').pop().toLowerCase()));
    if (!ok.length) return;
    const stats = await Promise.all(ok.map((p) => neo.stat(p)));
    setFiles((cur) => (single ? [stats[stats.length - 1]] : [...cur, ...stats.filter((s) => !cur.some((c) => c.path === s.path))]));
  };
  const browse = async () => add(await neo.pick(kind, !single));
  const remove = (p) => setFiles((cur) => cur.filter((f) => f.path !== p));
  return { files, setFiles, add, browse, remove, clear: () => setFiles([]) };
}

export function Drop({ files, text, slim }) {
  const [over, setOver] = useState(false);
  return (
    <button
      className={'drop' + (over ? ' over' : '') + (slim ? ' slim' : '')}
      onClick={files.browse}
      onDragOver={(e) => { e.preventDefault(); setOver(true); }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => { e.preventDefault(); setOver(false); files.add([...e.dataTransfer.files].map((f) => neo.pathOf(f))); }}
    >
      <svg aria-hidden="true" width={slim ? 20 : 28} height={slim ? 20 : 28} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d="M12 16V4M7 9l5-5 5 5M4 20h16" /></svg>
      <b>{text}</b>
      <span className="muted">or click to browse</span>
    </button>
  );
}

export function FileRows({ files, meta }) {
  return files.files.map((f) => (
    <div className="file" key={f.path}>
      <div className="name" title={f.path}>{f.name}</div>
      <div className="muted">{meta ? meta(f) : fmtSize(f.size)}</div>
      <button className="x" aria-label={'Remove ' + f.name} onClick={() => files.remove(f.path)}>×</button>
    </div>
  ));
}

/** Runs a job in the main process and tracks progress and the result. */
export function useJob() {
  const [state, setState] = useState({ busy: false, progress: null, result: null });
  useEffect(() => neo.onProgress((p) => setState((s) => (s.busy ? { ...s, progress: p } : s))), []);
  const run = async (tool, args) => {
    setState({ busy: true, progress: null, result: null });
    const result = await neo.job(tool, args);
    setState({ busy: false, progress: null, result });
    return result;
  };
  return { ...state, run, reset: () => setState({ busy: false, progress: null, result: null }) };
}

export function RunArea({ job, label, disabled, onRun }) {
  const r = job.result;
  return (
    <>
      <button className="primary" disabled={disabled || job.busy} onClick={onRun}>{job.busy ? 'Working…' : label}</button>
      {job.busy && (
        <div className={'bar' + (job.progress == null ? ' wait' : '')} role="progressbar" aria-label="Progress">
          <i style={job.progress == null ? undefined : { width: Math.round(job.progress * 100) + '%' }} />
        </div>
      )}
      {r && !r.ok && <div className="result bad" role="alert">{r.error}</div>}
      {r && r.ok && (
        <div className="result" role="status">
          <b>Done. Saved {r.outputs.length} {r.outputs.length === 1 ? 'file' : 'files'} next to the original.</b>
          {r.rows.length > 0 && (
            <table><tbody>{r.rows.map((x, i) => (
              <tr key={i}><td>{x.name}</td><td>{fmtSize(x.before)} → {fmtSize(x.after)}</td></tr>
            ))}</tbody></table>
          )}
          {r.warnings.map((w, i) => <div className="warn" key={i}>{w}</div>)}
          <div><button className="btn" onClick={() => neo.reveal(r.folder || r.outputs[0])}>Show in folder</button></div>
        </div>
      )}
      {!r && !job.busy && <p className="muted small">Saved next to the original with a new name. The original is never changed.</p>}
    </>
  );
}

/**
 * A grid of cards that can be dragged into a new order. The dragged card lifts and
 * follows the pointer; the others slide aside to open a gap.
 */
export function SortGrid({ items, keyOf, selected, onSelect, onReorder, render }) {
  const grid = useRef(null);
  const slots = useRef([]);
  const start = useRef(null);
  const [drag, setDrag] = useState(null);

  const down = (i) => (e) => {
    if (e.button !== 0 || e.target.closest('.x')) return;
    slots.current = [...grid.current.children].map((el) => { const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; });
    start.current = { x: e.clientX, y: e.clientY };
    e.currentTarget.setPointerCapture(e.pointerId);
    onSelect?.(i);
    setDrag({ from: i, to: i, dx: 0, dy: 0 });
  };
  const move = (e) => {
    if (!drag) return;
    const q = slots.current, me = q[drag.from];
    const dx = e.clientX - start.current.x, dy = e.clientY - start.current.y;
    const cx = me.x + me.w / 2 + dx, cy = me.y + me.h / 2 + dy;
    let to = drag.from, best = Infinity;
    q.forEach((r, j) => { const v = (r.x + r.w / 2 - cx) ** 2 + (r.y + r.h / 2 - cy) ** 2; if (v < best) { best = v; to = j; } });
    setDrag({ from: drag.from, to, dx, dy });
  };
  const up = () => {
    if (!drag) return;
    if (drag.from !== drag.to) onReorder(drag.from, drag.to);
    setDrag(null);
  };

  return (
    <div className="cards" ref={grid}>
      {items.map((it, i) => {
        let np = i, style, cls = 'card';
        if (drag && slots.current.length === items.length) {
          const q = slots.current;
          if (i === drag.from) { np = drag.to; cls += ' lift'; style = { transform: `translate(${drag.dx}px,${drag.dy}px) scale(1.05) rotate(2deg)` }; }
          else {
            if (drag.from < drag.to && i > drag.from && i <= drag.to) np = i - 1;
            if (drag.from > drag.to && i >= drag.to && i < drag.from) np = i + 1;
            cls += ' slide'; style = { transform: `translate(${q[np].x - q[i].x}px,${q[np].y - q[i].y}px)` };
          }
        }
        return (
          <div key={keyOf(it)} role="button" tabIndex={0} className={cls} style={style} aria-pressed={selected === i}
            onPointerDown={down(i)} onPointerMove={move} onPointerUp={up} onPointerCancel={up}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelect?.(i); } }}>
            {render(it, np)}
          </div>
        );
      })}
    </div>
  );
}

export const moved = (arr, from, to) => { const o = arr.slice(); const [t] = o.splice(from, 1); o.splice(to, 0, t); return o; };

/** Loads page thumbnails for a PDF in small batches; returns { [page]: dataUrl }. */
export function useThumbs(file, pages, width = 240) {
  const [map, setMap] = useState({});
  const have = useRef({ file: null, pages: new Set() });
  const key = file + '|' + pages.join(',');
  useEffect(() => {
    let dead = false;
    if (have.current.file !== file) { have.current = { file, pages: new Set() }; setMap({}); }
    const todo = pages.filter((p) => !have.current.pages.has(p));
    if (!file || !todo.length) return;
    (async () => {
      for (let i = 0; i < todo.length && !dead; i += 8) {
        const batch = todo.slice(i, i + 8);
        try {
          const urls = await neo.pdfThumbs(file, batch, width);
          if (dead || have.current.file !== file) return;
          batch.forEach((p) => have.current.pages.add(p));
          setMap((m) => { const n = { ...m }; batch.forEach((p, k) => { n[p] = urls[k]; }); return n; });
        } catch { return; }
      }
    })();
    return () => { dead = true; };
  }, [key]);
  return map;
}
