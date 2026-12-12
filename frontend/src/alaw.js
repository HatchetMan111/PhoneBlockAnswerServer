// G.711 A-law (8 kHz) -> 16-bit PCM -> PCM WAV, ported from the native
// phoneblock rec.js. The dongle stores recordings as raw A-law (GET
// /pb/api/recording?seq=N); browsers will not play that, so we decode and wrap
// it in a 44-byte RIFF/WAVE header for an <audio> element / download.

// One A-law byte -> signed 16-bit PCM (ITU-T reference, as audio.c).
export function alawToPcm(a) {
  a ^= 0x55;
  const mant = (a & 0x0f) << 4;
  const seg = (a & 0x70) >> 4;
  const mag = seg === 0 ? mant + 8 : (mant + 0x108) << (seg - 1);
  return a & 0x80 ? mag : -mag;
}

export function decodeAlaw(alaw) {
  const pcm = new Int16Array(alaw.length);
  for (let i = 0; i < alaw.length; i++) pcm[i] = alawToPcm(alaw[i]);
  return pcm;
}

// 16-bit PCM, mono, 8 kHz -> RIFF/WAVE ArrayBuffer (format 1 = PCM).
export function pcmToWav(pcm) {
  const buf = new ArrayBuffer(44 + pcm.length * 2);
  const v = new DataView(buf);
  const tag = (o, s) => {
    for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i));
  };
  tag(0, 'RIFF');
  v.setUint32(4, 36 + pcm.length * 2, true);
  tag(8, 'WAVE');
  tag(12, 'fmt ');
  v.setUint32(16, 16, true); // fmt chunk size
  v.setUint16(20, 1, true); // PCM
  v.setUint16(22, 1, true); // mono
  v.setUint32(24, 8000, true); // sample rate
  v.setUint32(28, 16000, true); // byte rate = 8000 * 2
  v.setUint16(32, 2, true); // block align
  v.setUint16(34, 16, true); // bits per sample
  tag(36, 'data');
  v.setUint32(40, pcm.length * 2, true);
  for (let i = 0; i < pcm.length; i++) v.setInt16(44 + i * 2, pcm[i], true);
  return buf;
}

// Fetch a raw A-law recording and return a WAV Blob URL.
// The caller owns the URL and must revoke it (URL.revokeObjectURL) when done.
export async function recordingToWavUrl(seq) {
  const r = await fetch(`/pb/api/recording?seq=${encodeURIComponent(seq)}`);
  if (!r.ok) throw new Error(`recording ${seq}: HTTP ${r.status}`);
  const alaw = new Uint8Array(await r.arrayBuffer());
  const wav = pcmToWav(decodeAlaw(alaw));
  return URL.createObjectURL(new Blob([wav], { type: 'audio/wav' }));
}

// Fetch a recording, decode it and download it as a playable .wav file
// (browsers/players cannot open the raw .al A-law stream directly).
export async function downloadRecordingWav(seq) {
  const url = await recordingToWavUrl(seq);
  const a = document.createElement('a');
  a.href = url;
  a.download = `call-${seq}.wav`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Revoke delayed so the browser has taken the blob for the download.
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}