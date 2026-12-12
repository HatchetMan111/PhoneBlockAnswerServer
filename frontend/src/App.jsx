import { useEffect, useState, useCallback, useMemo, useRef } from 'react';
import {
  getStatus,
  getCalls,
  postConfig,
  runSync,
  deleteRecording,
  getDialog,
} from './api.js';
import { recordingToWavUrl, downloadRecordingWav } from './alaw.js';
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

// Wire names come from assessment_string() in the engine (web.c) - keep in sync.
const ASSESS = {
  legitimate: { label: 'OK', cls: 'good' },
  suspect: { label: 'Verdacht', cls: 'warn' },
  spam: { label: 'Spam', cls: 'bad' },
  spam_list: { label: 'Spam-Liste', cls: 'bad' },
  blacklist: { label: 'Blocklist', cls: 'bad' },
  name_pattern: { label: 'Namensmuster', cls: 'warn' },
  test: { label: 'Test', cls: 'mid' },
  error: { label: 'Fehler', cls: 'bad' },
  unknown: { label: 'Unbekannt', cls: 'mid' },
  // legacy aliases, kept harmless
  warning: { label: 'Warnung', cls: 'warn' },
  ok: { label: 'OK', cls: 'good' },
};

// --- one call row with inline recording player -----------------------------

function CallRow({ call, onDeleted }) {
  const [playing, setPlaying] = useState(false);
  const [busy, setBusy] = useState(false);
  const audioRef = useRef(null);
  const urlRef = useRef(null);
  const rec_s = call.rec_s || 0;
  const a = ASSESS[call.assessment] || { label: call.assessment || '–', cls: 'mid' };

  const stop = useCallback(() => {
    if (audioRef.current) {
      audioRef.current.onended = null;
      audioRef.current.pause();
      audioRef.current = null;
    }
    if (urlRef.current) {
      URL.revokeObjectURL(urlRef.current);
      urlRef.current = null;
    }
    setPlaying(false);
  }, []);

  useEffect(() => stop, [stop]); // cleanup on unmount

  const play = async () => {
    if (playing) {
      stop();
      return;
    }
    setBusy(true);
    try {
      const url = await recordingToWavUrl(call.seq);
      const audio = new Audio(url);
      urlRef.current = url;
      audioRef.current = audio;
      audio.onended = stop;
      audio.onerror = stop;
      setPlaying(true);
      await audio.play();
    } catch (e) {
      stop();
      alert('Abspielen fehlgeschlagen:\n' + e.message);
    } finally {
      setBusy(false);
    }
  };

  const download = async () => {
    setBusy(true);
    try {
      await downloadRecordingWav(call.seq);
    } catch (e) {
      alert('Download fehlgeschlagen:\n' + e.message);
    } finally {
      setBusy(false);
    }
  };

  const del = async () => {
    if (!confirm(`Aufnahme zu Anruf ${call.seq} löschen?`)) return;
    stop();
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
          <strong>{call.display || call.number || 'Unbekannte Nummer'}</strong>
          <span className="muted">
            {[call.label && call.label !== call.number ? call.label : null,
              call.location,
              call.duration_s > 0 ? `${call.duration_s} s Gespräch` : null,
              call.direct_votes > 0 ? `${call.direct_votes} Stimmen` : null,
            ].filter(Boolean).join(' · ')}
          </span>
        </div>
        <span className="muted age">{humanAge(call.age_s)}</span>
      </div>
      {rec_s > 0 && (
        <div className="call-rec">
          <button
            className={`btn tiny${playing ? ' playing' : ''}`}
            onClick={play}
            disabled={busy}
          >
            {playing ? '■ Stop' : `▶ ${rec_s} s anhören`}
          </button>
          <button className="btn tiny ghost" onClick={download} disabled={busy}>
            ↓ WAV
          </button>
          <button
            className="btn tiny danger"
            onClick={del}
            disabled={busy}
            aria-label={`Aufnahme ${call.seq} löschen`}
            title="Aufnahme löschen"
          >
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
  const [playingKey, setPlayingKey] = useState(null);
  const [loadId, setLoadId] = useState(0);
  const audioRef = useRef(null);
  const urlRef = useRef(null);

  const stop = useCallback(() => {
    if (audioRef.current) {
      audioRef.current.onended = null;
      audioRef.current.pause();
      audioRef.current = null;
    }
    if (urlRef.current) {
      URL.revokeObjectURL(urlRef.current);
      urlRef.current = null;
    }
    setPlayingKey(null);
  }, []);

  useEffect(() => stop, [stop]); // cleanup on unmount

  useEffect(() => {
    stop();
    if (!present) { setBuf(null); setErr(null); return; }
    let alive = true;
    getDialog()
      .then((b) => { if (alive) { setBuf(b); setErr(null); } })
      .catch((e) => { if (alive) setErr(e.message); });
    return () => { alive = false; stop(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [present, lang, speaker, loadId]);

  // Parse in useMemo so a bad set surfaces as state, not a setState-in-render.
  const { parsed, parseErr } = useMemo(() => {
    if (!buf) return { parsed: null, parseErr: null };
    try {
      return { parsed: parsePbds(buf), parseErr: null };
    } catch (e) {
      return { parsed: null, parseErr: e.message };
    }
  }, [buf]);

  const play = async (pi, ci) => {
    const key = `${pi}:${ci}`;
    if (playingKey === key) {
      stop();
      return;
    }
    const clip = parsed && parsed.clips[pi] && parsed.clips[pi][ci];
    if (!clip) return;
    stop();
    try {
      const url = clipToWavUrl(buf, clip);
      const audio = new Audio(url);
      urlRef.current = url;
      audioRef.current = audio;
      audio.onended = stop;
      audio.onerror = stop;
      setPlayingKey(key);
      await audio.play();
    } catch (e) {
      stop();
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
      {parseErr && (
        <div className="banner bad">Clip-Satz konnte nicht gelesen werden: {parseErr}</div>
      )}
      {parsed && (
        <div className="phases">
          {parsed.clips.map((clips, pi) => {
            const ph = PHASES[pi] || { id: `phase-${pi}`, label: `Phase ${pi + 1}` };
            return (
              <div className="phase" key={ph.id}>
                <div className="phase-id">
                  <strong>{ph.label}</strong>
                  <span className="muted">{clips.length} Clips</span>
                </div>
                <div className="phase-clips">
                  {clips.map((_, ci) => {
                    const key = `${pi}:${ci}`;
                    const isPlaying = playingKey === key;
                    return (
                      <button
                        key={ci}
                        className={`btn tiny${isPlaying ? ' playing' : ''}`}
                        onClick={() => play(pi, ci)}
                        aria-label={`${ph.label}, Clip ${ci + 1} ${isPlaying ? 'stoppen' : 'anhören'}`}
                        title={`Clip ${ci + 1} ${isPlaying ? 'stoppen' : 'anhören'}`}
                      >
                        {isPlaying ? '■' : '▶'} {ci + 1}
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      )}
      {present && !parsed && !err && !parseErr && <p className="muted">Lade Clip-Satz …</p>}
      {present && (
        <div className="row" style={{ marginTop: 12 }}>
          <button className="btn tiny" onClick={() => setLoadId((n) => n + 1)} disabled={busy}>
            ↻ Erneut laden
          </button>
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
  const inflight = useRef(false);

  const refresh = useCallback(async () => {
    if (inflight.current) return;
    inflight.current = true;
    try {
      const [s, c] = await Promise.all([getStatus(), getCalls()]);
      setStatus(s);
      setCalls(c.calls || []);
      setError(null);
    } catch (e) {
      setError(e.message);
    } finally {
      inflight.current = false;
    }
  }, []);

  useEffect(() => {
    refresh();
    const t = setInterval(refresh, 5000);
    return () => clearInterval(t);
  }, [refresh]);

  const flash = (msgText) => {
    setNotice(msgText);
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
  // Engine status: ab_mode is nested as dialog.mode (see handle_status).
  const dialogOn = !!(status && status.dialog && status.dialog.mode === 'dialog');
  const clipsPresent = !!(status && status.dialog && status.dialog.clips_present);
  const loaded = status !== null;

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
              disabled={busy || !loaded || (status && status.ui_lang === 'de')}
            >
              DE
            </button>
            <button
              className={`btn tiny ${status && status.ui_lang === 'en' ? 'primary' : ''}`}
              onClick={() => setLang('en')}
              disabled={busy || !loaded || (status && status.ui_lang === 'en')}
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
          <strong>Engine nicht erreichbar.</strong> {error}{' '}
          <button
            className="btn tiny"
            onClick={refresh}
            style={{ marginLeft: 8 }}
          >
            ↻ Erneut versuchen
          </button>
        </div>
      )}
      {notice && <div className="banner good">{notice}</div>}

      <section className="cards">
        <div className="card">
          <span className="k">Modus</span>
          <span className="v">{loaded ? (dialogOn ? 'Dialog' : 'Ansage') : '…'}</span>
          <div className="row">
            <button
              className={`btn tiny ${dialogOn ? 'primary' : ''}`}
              onClick={() => setMode('dialog')}
              disabled={busy || !loaded || dialogOn}
            >
              Dialog
            </button>
            <button
              className={`btn tiny ${!dialogOn ? 'primary' : ''}`}
              onClick={() => setMode('announcement')}
              disabled={busy || !loaded || !dialogOn}
            >
              Ansage
            </button>
          </div>
        </div>

        <div className="card">
          <span className="k">Aufzeichnung</span>
          <span className={`v ${rec.enabled ? 'ok' : 'muted'}`}>
            {!loaded ? '…' : rec.available ? (rec.enabled ? 'aktiv' : 'aus') : 'nicht verfügbar'}
          </span>
          <button className="btn tiny" onClick={toggleRec} disabled={busy || !loaded || !rec.available}>
            {rec.enabled ? 'Ausschalten' : 'Einschalten'}
          </button>
        </div>

        <div className="card">
          <span className="k">Aufnahmen</span>
          <span className="v">
            {loaded ? rec.count || 0 : '…'}
            {loaded && (
              <span className="muted"> / {humanBytes(rec.used_bytes)} von {humanBytes(rec.cap_bytes)}</span>
            )}
          </span>
          <span className="muted small">max. {loaded ? rec.max_s || '–' : '…'} s pro Anruf</span>
        </div>

        <div className="card">
          <span className="k">Dialog-Clips</span>
          <span className="v">{!loaded ? '…' : clipsPresent ? 'geladen' : 'fehlt'}</span>
          <button className="btn tiny" onClick={sync} disabled={busy || !loaded}>
            Sync starten
          </button>
        </div>
      </section>

      <DialogPanel
        present={clipsPresent}
        lang={status && status.dialog ? status.dialog.clips_lang : ''}
        speaker={status && status.dialog ? status.dialog.clips_speaker : ''}
        onSync={sync}
        busy={busy}
      />

      <section className="panel">
        <div className="panel-head">
          <h2>Anrufe</h2>
          <span className="row-head">
            <span className="muted">{calls.length} in der Liste</span>
            <button className="btn tiny ghost" onClick={refresh} disabled={busy} title="Aktualisieren">
              ↻
            </button>
          </span>
        </div>
        {calls.length === 0 && !error && (
          <p className="muted">{loaded ? 'Noch keine Anrufe.' : 'Lade …'}</p>
        )}
        {calls.map((c, i) => (
          <CallRow
            key={c.seq ?? `call-${i}`}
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