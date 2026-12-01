import { useEffect, useState, useCallback } from 'react';
import {
  getStatus,
  getCalls,
  postConfig,
  runSync,
  deleteRecording,
  getDialog,
} from './api.js';
import { recordingToWavUrl } from './alaw.js';
import { parsePbds, clipToWavUrl, PHASES } from './dialog.js';

// --- small helpers ---------------------------------------------------------

function humanBytes(n) {
  if (!n && n !== 0) return '–';
  const u = ['B', 'KB', 'MB', 'GB'];
  let i = 0;
  let v = Number(n);
  while (v >= 1024 && i < u.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(v < 10 && i > 0 ? 1 : 0)} ${u[i]}`;
}

function humanAge(s) {
  if (s == null || s < 0) return '–';
  if (s < 60) return `vor ${s} s`;
  if (s < 3600) return `vor ${Math.floor(s / 60)} min`;
  if (s < 86400) return `vor ${Math.floor(s / 3600)} h`;
  return `vor ${Math.floor(s / 86400)} d`;
}

const ASSESS = {
  spam: { label: 'Spam', cls: 'bad' },
  warning: { label: 'Warnung', cls: 'warn' },
  unknown: { label: 'Unbekannt', cls: 'mid' },
  ok: { label: 'OK', cls: 'good' },
};

// --- one call row with inline recording player -----------------------------

function CallRow({ call, onDeleted }) {
  const [playing, setPlaying] = useState(false);
  const [busy, setBusy] = useState(false);
  const rec_s = call.rec_s || 0;
  const a = ASSESS[call.assessment] || { label: call.assessment || '–', cls: 'mid' };

  const play = async () => {
    if (playing) return;
    setBusy(true);
    try {
      const url = await recordingToWavUrl(call.seq);
      const audio = new Audio(url);
      audio.onended = () => setPlaying(false);
      await audio.play();
      setPlaying(true);
    } catch (e) {
      alert('Abspielen fehlgeschlagen:\n' + e.message);
    } finally {
      setBusy(false);
    }
  };

  const del = async () => {
    if (!confirm(`Aufnahme zu Anruf ${call.seq} löschen?`)) return;
    setBusy(true);
    try {
      await deleteRecording(call.seq);
      onDeleted(call.seq);
    } catch (e) {
      alert('Löschen fehlgeschlagen:\n' + e.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="call">
      <div className="call-main">
        <span className={`badge ${a.cls}`}>{a.label}</span>
        <div className="call-id">
          <strong>{call.display || call.number || 'Unbekannt'}</strong>
          {call.label && call.label !== call.number && (
            <span className="muted">{call.label}</span>
          )}
          {call.location && <span className="muted">{call.location}</span>}
        </div>
        <span className="muted age">{humanAge(call.age_s)}</span>
      </div>
      {rec_s > 0 && (
        <div className="call-rec">
          <button className="btn tiny" onClick={play} disabled={busy || playing}>
            {playing ? '▶ läuft …' : `▶ ${rec_s} s anhören`}
          </button>
          <a
            className="btn tiny ghost"
            href={`/pb/api/recording?seq=${call.seq}`}
            download={`call-${call.seq}.al`}
          >
            ↓ .al
          </a>
          <button className="btn tiny danger" onClick={del} disabled={busy}>
            ✕
          </button>
        </div>
      )}
    </div>
  );
}

// --- dialog phase preview --------------------------------------------------

function DialogPanel({ present, lang, speaker, onSync, busy }) {
  const [buf, setBuf] = useState(null);
  const [err, setErr] = useState(null);
  const [playing, setPlaying] = useState(-1);

  useEffect(() => {
    if (!present) { setBuf(null); return; }
    let alive = true;
    getDialog()
      .then((b) => { if (alive) { setBuf(b); setErr(null); } })
      .catch((e) => { if (alive) setErr(e.message); });
    return () => { alive = false; };
  }, [present, lang, speaker]);

  let parsed = null;
  if (buf) {
    try { parsed = parsePbds(buf); } catch (e) { setErr(e.message); }
  }

  const play = async (pi, ci) => {
    if (!parsed || playing >= 0) return;
    const clip = parsed.clips[pi] && parsed.clips[pi][ci];
    if (!clip) return;
    try {
      const url = clipToWavUrl(buf, clip);
      const audio = new Audio(url);
      audio.onended = () => setPlaying(-1);
      await audio.play();
      setPlaying(pi);
    } catch (e) {
      alert('Abspielen fehlgeschlagen:\n' + e.message);
    }
  };

  return (
    <section className="panel">
      <div className="panel-head">
        <h2>Dialog-Phasen</h2>
        <span className="muted">
          {present ? `${lang || '–'}${speaker ? ' · ' + speaker : ''}` : 'kein Satz geladen'}
        </span>
      </div>
      {!present && (
        <p className="muted">
          Noch kein Dialog-Clip-Satz auf dem Gerät. Einmal „Sync starten", dann
          lassen sich die Phasen hier anhören.
        </p>
      )}
      {err && <div className="banner bad">{err}</div>}
      {parsed && (
        <div className="phases">
          {PHASES.slice(0, parsed.P).map((ph, pi) => (
            <div className="phase" key={ph.id}>
              <div className="phase-id">
                <strong>{ph.label}</strong>
                <span className="muted">{parsed.counts[pi]} Clips</span>
              </div>
              <div className="phase-clips">
                {parsed.clips[pi].map((_, ci) => (
                  <button
                    key={ci}
                    className="btn tiny"
                    onClick={() => play(pi, ci)}
                    disabled={playing >= 0}
                    title={`Clip ${ci + 1} anhören`}
                  >
                    {playing === pi ? '▶' : '▶'} {ci + 1}
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
      {present && !parsed && !err && <p className="muted">Lade Clip-Satz …</p>}
      {present && (
        <div className="row" style={{ marginTop: 12 }}>
          <button className="btn tiny" onClick={onSync} disabled={busy}>
            Sync erneut starten
          </button>
        </div>
      )}
    </section>
  );
}

// --- the app ---------------------------------------------------------------

export default function App() {
  const [status, setStatus] = useState(null);
  const [calls, setCalls] = useState([]);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(null);
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const [s, c] = await Promise.all([getStatus(), getCalls()]);
      setStatus(s);
      setCalls(c.calls || []);
      setError(null);
    } catch (e) {
      setError(e.message);
    }
  }, []);

  useEffect(() => {
    refresh();
    const t = setInterval(refresh, 5000);
    return () => clearInterval(t);
  }, [refresh]);

  const flash = (msg) => {
    setNotice(msg);
    setTimeout(() => setNotice(null), 4000);
  };

  const setMode = async (mode) => {
    setBusy(true);
    try {
      await postConfig({ ab_mode: mode });
      flash(mode === 'dialog' ? 'Dialog-Modus aktiviert' : 'Ansage-Modus aktiviert');
      await refresh();
    } catch (e) {
      alert('Speichern fehlgeschlagen:\n' + e.message);
    } finally {
      setBusy(false);
    }
  };

  const toggleRec = async () => {
    const on = !(status && status.recording && status.recording.enabled);
    setBusy(true);
    try {
      await postConfig({ rec_enabled: on ? '1' : '0' });
      flash(on ? 'Aufzeichnung eingeschaltet' : 'Aufzeichnung ausgeschaltet');
      await refresh();
    } catch (e) {
      alert('Speichern fehlgeschlagen:\n' + e.message);
    } finally {
      setBusy(false);
    }
  };

  const sync = async () => {
    setBusy(true);
    try {
      await runSync();
      flash('Synchronisation gestartet – Dialog-Clips werden geladen');
      await refresh();
    } catch (e) {
      alert('Sync fehlgeschlagen:\n' + e.message);
    } finally {
      setBusy(false);
    }
  };

  const setLang = async (lang) => {
    setBusy(true);
    try {
      await postConfig({ ui_lang: lang });
      flash(`Sprache auf ${lang.toUpperCase()} – jetzt „Sync starten", damit Clips/Engine umgestellt werden`);
      await refresh();
    } catch (e) {
      alert('Sprache ändern fehlgeschlagen:\n' + e.message);
    } finally {
      setBusy(false);
    }
  };

  const rec = (status && status.recording) || {};
  const dialogOn = status && status.ab_mode === 'dialog';

  return (
    <div className="wrap">
      <header className="top">
        <div className="brand">
          <span className="logo">☎</span>
          <div>
            <h1>PhoneBlock Console</h1>
            <p className="muted">Spam-Anrufe verwickeln · Gespräche mitschneiden · lokal</p>
          </div>
        </div>
        <div className="top-actions">
          <div className="lang">
            <span className="muted small">Sprache</span>
            <button
              className={`btn tiny ${status && status.ui_lang === 'de' ? 'primary' : ''}`}
              onClick={() => setLang('de')}
              disabled={busy}
            >
              DE
            </button>
            <button
              className={`btn tiny ${status && status.ui_lang === 'en' ? 'primary' : ''}`}
              onClick={() => setLang('en')}
              disabled={busy}
            >
              EN
            </button>
          </div>
          <a className="btn ghost" href="/pb/" target="_blank" rel="noreferrer">
            Native UI ↗
          </a>
        </div>
      </header>

      {error && (
        <div className="banner bad">
          <strong>Engine nicht erreichbar.</strong> {error}
        </div>
      )}
      {notice && <div className="banner good">{notice}</div>}

      <section className="cards">
        <div className="card">
          <span className="k">Modus</span>
          <span className="v">{dialogOn ? 'Dialog' : 'Ansage'}</span>
          <div className="row">
            <button
              className={`btn tiny ${dialogOn ? '' : 'primary'}`}
              onClick={() => setMode('dialog')}
              disabled={busy}
            >
              Dialog
            </button>
            <button
              className={`btn tiny ${dialogOn ? 'primary' : ''}`}
              onClick={() => setMode('announcement')}
              disabled={busy}
            >
              Ansage
            </button>
          </div>
        </div>

        <div className="card">
          <span className="k">Aufzeichnung</span>
          <span className={`v ${rec.enabled ? 'ok' : 'muted'}`}>
            {rec.available ? (rec.enabled ? 'aktiv' : 'aus') : 'nicht verfügbar'}
          </span>
          <button className="btn tiny" onClick={toggleRec} disabled={busy || !rec.available}>
            {rec.enabled ? 'Ausschalten' : 'Einschalten'}
          </button>
        </div>

        <div className="card">
          <span className="k">Aufnahmen</span>
          <span className="v">
            {rec.count || 0}
            <span className="muted"> / {humanBytes(rec.used_bytes)} von {humanBytes(rec.cap_bytes)}</span>
          </span>
          <span className="muted small">max. {rec.max_s || '–'} s pro Anruf</span>
        </div>

        <div className="card">
          <span className="k">Dialog-Clips</span>
          <span className="v">{dialogOn ? 'genutzt' : 'bereit'}</span>
          <button className="btn tiny" onClick={sync} disabled={busy}>
            Sync starten
          </button>
        </div>
      </section>

      <DialogPanel
        present={!!(status && status.dialog && status.dialog.clips_present)}
        lang={status && status.dialog ? status.dialog.clips_lang : ''}
        speaker={status && status.dialog ? status.dialog.clips_speaker : ''}
        onSync={sync}
        busy={busy}
      />

      <section className="panel">
        <div className="panel-head">
          <h2>Anrufe</h2>
          <span className="muted">{calls.length} in der Liste</span>
        </div>
        {calls.length === 0 && !error && <p className="muted">Noch keine Anrufe.</p>}
        {calls.map((c) => (
          <CallRow
            key={c.seq}
            call={c}
            onDeleted={(seq) => {
              setCalls((xs) => xs.filter((x) => x.seq !== seq));
              refresh();
            }}
          />
        ))}
      </section>

      <footer className="muted small">
        Engine: {status && status.time && status.time.local ? status.time.local : '–'}
        {status && status.firmware && status.firmware.channel
          ? ' · Kanal ' + status.firmware.channel
          : ''}
      </footer>
    </div>
  );
}