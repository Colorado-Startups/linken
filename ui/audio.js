// SPDX-License-Identifier: Apache-2.0
// Muteable Web Audio 4-note Ocarina chime synth (zero external audio files, zero autoplay on load).

const STORAGE_KEY = 'linken_audio_muted';
const NOTES = [587.33, 698.46, 880.0, 1174.66]; // D5, F5, A5, D6

export function createAudioController() {
  let muted = false;
  try {
    muted = localStorage.getItem(STORAGE_KEY) === '1';
  } catch { /* ignore storage unavailable */ }

  let ctx = null;

  const isMuted = () => muted;

  const toggleMute = () => {
    muted = !muted;
    try {
      localStorage.setItem(STORAGE_KEY, muted ? '1' : '0');
    } catch { /* ignore */ }
    return muted;
  };

  const playChime = (kind = 'chime') => {
    if (muted || typeof window === 'undefined') return;
    const AudioCtor = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtor) return;
    if (!ctx) ctx = new AudioCtor();
    const now = ctx.currentTime;
    const seq = kind === 'warn' ? [329.63, 277.18] : NOTES;
    seq.forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, now + i * 0.085);
      gain.gain.setValueAtTime(0.001, now + i * 0.085);
      gain.gain.exponentialRampToValueAtTime(0.09, now + i * 0.085 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, now + i * 0.085 + 0.22);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + i * 0.085);
      osc.stop(now + i * 0.085 + 0.24);
    });
  };

  return { isMuted, toggleMute, playChime };
}
