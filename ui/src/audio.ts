// SPDX-License-Identifier: Apache-2.0
// Muteable Web Audio 3D-realm synth FX backed by @colorado-startups/character-kit/game (zero external audio files, zero autoplay on load).
import { createProceduralSfx } from '@colorado-startups/character-kit/game';

export type SoundKind = 'chime' | 'chest' | 'hit' | 'warn';
export interface AudioController { isMuted: () => boolean; toggleMute: () => boolean; playChime: (kind?: SoundKind) => void }

const STORAGE_KEY = 'linken_audio_muted';

export function createAudioController(): AudioController {
  let muted = false;
  try {
    muted = localStorage.getItem(STORAGE_KEY) === '1';
  } catch { /* ignore storage unavailable */ }

  const sfx = createProceduralSfx({ muted });
  const isMuted = (): boolean => sfx.isMuted();

  const toggleMute = (): boolean => {
    const next = sfx.setMuted(!sfx.isMuted());
    try {
      localStorage.setItem(STORAGE_KEY, next ? '1' : '0');
    } catch { /* ignore */ }
    return next;
  };

  const playChime = (kind: SoundKind = 'chime'): void => {
    if (kind === 'chest') sfx.levelUp();
    else if (kind === 'hit') sfx.click();
    else if (kind === 'warn') sfx.shieldBlocked();
    else sfx.questComplete();
  };

  return { isMuted, toggleMute, playChime };
}
