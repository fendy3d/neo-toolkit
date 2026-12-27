import React, { useEffect, useState } from 'react';
import { Compress, Unlock, PdfJpg, Convert, Combine, Split, Pages, Trim } from './tools.jsx';
import ScanTool from './scan/ScanTool.tsx';

const GROUPS = [
  { name: 'PDF', color: '#C2410C', tint: '#FBE4D8', items: [
    { id: 'pdf-compress', label: 'Compress', title: 'Compress PDF', desc: 'Make PDFs smaller for email, WhatsApp or upload limits.', el: <Compress tool="pdf-compress" kind="pdf" drop="Drop PDFs here" action="Compress PDF" unit="KB" hint="500" /> },
    { id: 'pdf-combine', label: 'Combine', title: 'Combine PDFs', desc: 'Join several PDFs into one file, in the order you choose.', el: <Combine /> },
    { id: 'pdf-split', label: 'Split', title: 'Split PDF', desc: 'Break one PDF into several smaller PDFs.', el: <Split /> },
    { id: 'pdf-unlock', label: 'Unlock', title: 'Unlock PDF', desc: 'Remove the password and restrictions from a PDF you are allowed to open.', el: <Unlock /> },
    { id: 'pdf-jpg', label: 'PDF ↔ JPG', title: 'PDF ↔ JPG', desc: 'Turn PDF pages into pictures, or pictures into a PDF.', el: <PdfJpg /> },
    { id: 'pdf-pages', label: 'Rearrange', title: 'Rearrange pages', desc: 'Reorder, rotate or remove pages, then save a new PDF.', el: <Pages /> },
  ] },
  { name: 'Scan', color: '#BE185D', tint: '#FBDCE8', items: [
    // rendered below: it has to know when it is on screen
    { id: 'scan', label: 'Worksheets & books', title: 'Scan to PDF', desc: 'Photograph worksheets and books with the CZUR or any camera, clean them up and save a PDF.' },
  ] },
  { name: 'Video', color: '#2F5BEA', tint: '#DFE7FD', items: [
    { id: 'vid-compress', label: 'Compress', title: 'Compress video', desc: 'Shrink a video while keeping it watchable. The result is an MP4.', el: <Compress tool="vid-compress" kind="video" drop="Drop videos here" action="Compress video" unit="MB" hint="25" /> },
    { id: 'vid-trim', label: 'Trim', title: 'Trim video', desc: 'Cut a video into parts and keep the ones you want.', el: <Trim kind="video" /> },
    { id: 'vid-convert', label: 'Convert', title: 'Convert video', desc: 'Change between MP4 and MKV, or keep just the sound as MP3 or M4A.', el: <Convert /> },
  ] },
  { name: 'Image', color: '#0F766E', tint: '#D5EFEB', items: [
    { id: 'img-compress', label: 'Compress', title: 'Compress images', desc: 'Make JPG, PNG and WebP pictures smaller, many at once.', el: <Compress tool="img-compress" kind="image" drop="Drop images here" action="Compress images" unit="KB" hint="300" /> },
  ] },
  { name: 'Audio', color: '#7C3AED', tint: '#EBE1FD', items: [
    { id: 'aud-trim', label: 'Trim', title: 'Trim audio', desc: 'Cut a recording into parts and keep the ones you want.', el: <Trim kind="audio" /> },
  ] },
];
const ALL = GROUPS.flatMap((g) => g.items);

/** Version and update status at the bottom of the sidebar. */
function Updates() {
  const [u, setU] = useState(null);
  useEffect(() => { window.neo.updateState().then(setU); return window.neo.onUpdate(setU); }, []);
  if (!u) return null;
  const text = {
    checking: 'Checking for updates…',
    downloading: `Downloading version ${u.next}… ${u.percent ?? 0}%`,
    ready: `Version ${u.next} is ready.`,
    current: 'You have the latest version.',
    error: u.message,
  }[u.state];
  return (
    <div className="updates">
      <div className="muted small">Version {u.version}</div>
      {text && <div className={'small' + (u.state === 'error' ? ' bad' : '')} role="status">{text}</div>}
      {u.state === 'ready' && <button className="btn strong" onClick={() => window.neo.installUpdate()}>Restart to update</button>}
      {['idle', 'current', 'error'].includes(u.state) && <button className="btn" onClick={() => window.neo.checkUpdate()}>Check for updates</button>}
    </div>
  );
}

export default function App() {
  const [id, setId] = useState('pdf-compress');
  const [scanOpen, setScanOpen] = useState(false);
  const cur = ALL.find((t) => t.id === id);
  return (
    <div className="app">
      <nav className="nav" aria-label="Tools">
        <div className="brand">Neo Toolkit</div>
        {GROUPS.map((g) => (
          <div className="group" key={g.name} style={{ '--gc': g.color, '--tint': g.tint }}>
            <div className="group-name" style={{ color: g.color }}><i />{g.name}</div>
            {g.items.map((t) => <button key={t.id} className="nav-item" aria-pressed={t.id === id} onClick={() => setId(t.id)}>{t.label}</button>)}
          </div>
        ))}
        <Updates />
      </nav>
      <main className="main">
        <header className="head" hidden={id === 'scan' && scanOpen}><h1>{cur.title}</h1><p>{cur.desc}</p></header>
        {/* every tool stays mounted so switching tools does not lose chosen files */}
        {ALL.map((t) => <div key={t.id} hidden={t.id !== id}>{t.id === 'scan' ? <ScanTool active={id === 'scan'} onOpenChange={setScanOpen} /> : t.el}</div>)}
      </main>
    </div>
  );
}
