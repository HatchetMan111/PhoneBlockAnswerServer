// Parse the PBDS dialog clip set (dialog.h) and turn a single clip into a WAV
// URL. The set is one file: header (magic "PBDS", version, P phases, header
// length H, clips-per-phase, then per clip a u32 offset + u32 length) followed
// by the raw A-law clips. All integers little-endian.

import { decodeAlaw, pcmToWav } from './alaw.js';

// The five known phases, in dialog_phase_t order.
export const PHASES = [
  { id: 'hello', label: 'Begrüßung' },
  { id: 'who-is-there', label: 'Wer ist da?' },
  { id: 'am-aparat', label: 'Am Apparat' },
  { id: 'question', label: 'Sinnlose Rückfrage' },
  { id: 'cant-hear-you', label: 'Ich kann Sie nicht hören' },
];

export function parsePbds(buf) {
  if (!buf || buf.byteLength < 8) {
    throw new Error('Dialog-Satz zu kurz oder leer.');
  }
  const v = new DataView(buf);
  const magic = String.fromCharCode(
    v.getUint8(0), v.getUint8(1), v.getUint8(2), v.getUint8(3)
  );
  if (magic !== 'PBDS') throw new Error('Kein gültiger Dialog-Satz (PBDS).');
  const version = v.getUint8(4);
  const P = v.getUint8(5);
  const H = v.getUint16(6, true);
  if (P === 0) throw new Error('Dialog-Satz ohne Phasen (P=0).');
  if (H < 8 || H > buf.byteLength) {
    throw new Error(`Ungültige Header-Länge im Dialog-Satz (H=${H}).`);
  }
  let o = 8;
  if (o + P > H) throw new Error('Dialog-Satz-Header abgeschnitten (Phasen).');
  const counts = [];
  for (let i = 0; i < P; i++) counts.push(v.getUint8(o++));
  const clips = [];
  for (let i = 0; i < P; i++) {
    const arr = [];
    for (let j = 0; j < counts[i]; j++) {
      if (o + 8 > H) throw new Error('Dialog-Satz-Header abgeschnitten (Clips).');
      const off = v.getUint32(o, true);
      const len = v.getUint32(o + 4, true);
      o += 8;
      if (len === 0 || off < H || off + len > buf.byteLength) {
        throw new Error(`Clip ${j + 1} der Phase ${i + 1} außerhalb des Satzes.`);
      }
      arr.push({ off, len });
    }
    clips.push(arr);
  }
  return { version, P, H, counts, clips };
}

// Extract one clip's raw A-law bytes from the set buffer.
export function clipBytes(buf, clip) {
  return new Uint8Array(buf.slice(clip.off, clip.off + clip.len));
}

// Decode a clip (A-law) and return a WAV Blob URL.
export function clipToWavUrl(buf, clip) {
  const wav = pcmToWav(decodeAlaw(clipBytes(buf, clip)));
  return URL.createObjectURL(new Blob([wav], { type: 'audio/wav' }));
}