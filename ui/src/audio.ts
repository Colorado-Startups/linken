// SPDX-License-Identifier: Apache-2.0
// Muteable Web Audio 3D-realm synth FX (zero external audio files, zero autoplay on load).

export type SoundKind = 'chime' | 'chest' | 'hit' | 'warn';
export interface AudioController { isMuted: () => boolean; toggleMute: () => boolean; playChime: (kind?: SoundKind) => void }
type WebkitWindow = typeof window & { webkitAudioContext?: typeof AudioContext };

const STORAGE_KEY = 'linken_audio_muted';
const FX: Record<SoundKind, readonly number[]> = {
  chime: [587.33, 698.46, 880.0, 1174.66],
  chest: [523.25, 587.33, 659.25, 880.0, 1046.5],
  hit: [440.0, 659.25],
  warn: [329.63, 277.18],
};

export function createAudioController(): AudioController {
  let muted = false;
  try {
    muted = localStorage.getItem(STORAGE_KEY) === '1';
  } catch { /* ignore storage unavailable */ }

  let ctx: AudioContext | null = null;
  const isMuted = (): boolean => muted;

  const toggleMute = (): boolean => {
    muted = !muted;
    try {
      localStorage.setItem(STORAGE_KEY, muted ? '1' : '0');
    } catch { /* ignore */ }
    return muted;
  };

  const playChime = (kind: SoundKind = 'chime'): void => {
    if (muted || typeof window === 'undefined') return;
    const AudioCtor = window.AudioContext || (window as WebkitWindow).webkitAudioContext;
    if (!AudioCtor) return;
    const audio = ctx || (ctx = new AudioCtor());
    const now = audio.currentTime;
    const seq = FX[kind] || FX.chime;
    const step = kind === 'hit' ? 0.055 : 0.08;
    seq.forEach((freq, i) => {
      const osc = audio.createOscillator();
      const gain = audio.createGain();
      osc.type = kind === 'warn' ? 'sawtooth' : 'triangle';
      osc.frequency.setValueAtTime(freq, now + i * step);
      gain.gain.setValueAtTime(0.001, now + i * step);
      gain.gain.exponentialRampToValueAtTime(0.085, now + i * step + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, now + i * step + 0.22);
      osc.connect(gain);
      gain.connect(audio.destination);
      osc.start(now + i * step);
      osc.stop(now + i * step + 0.24);
    });
  };

  return { isMuted, toggleMute, playChime };
}
