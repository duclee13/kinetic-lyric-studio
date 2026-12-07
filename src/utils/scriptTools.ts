import type { BackgroundConfig, OverlayScript } from '../types/overlay';

const DRAFT_STORAGE_KEY = 'kls_draft_v1';

export interface StoredDraft {
  presetId: string;
  jsonText: string;
  savedAt: number;
}

function roundTime(val: number): number {
  return Math.round(val * 100) / 100;
}

/**
 * Globally shifts all scene, token, and blink timestamps by deltaSec (e.g. -0.5, -0.1, +0.1, +0.5).
 * Safely clamps start >= 0 and preserves minimum duration > 0 so schema stays 100% valid.
 */
export function shiftScriptTiming(script: OverlayScript, deltaSec: number): OverlayScript {
  let maxEnd = script.meta.duration;

  const shiftedScenes = script.scenes.map((scene) => {
    const rawStart = roundTime(scene.start + deltaSec);
    const rawEnd = roundTime(scene.end + deltaSec);
    const span = Math.max(0.1, roundTime(scene.end - scene.start));
    const start = Math.max(0, rawStart);
    const end = Math.max(roundTime(start + 0.05), rawStart < 0 ? roundTime(start + span) : rawEnd);
    if (end > maxEnd) maxEnd = end;

    const shiftedTokens = scene.tokens.map((tok) => {
      const tRawStart = roundTime(tok.start + deltaSec);
      const tRawEnd = roundTime(tok.end + deltaSec);
      const tSpan = Math.max(0.08, roundTime(tok.end - tok.start));
      const tStart = Math.max(0, tRawStart);
      const tEnd = Math.max(
        roundTime(tStart + 0.05),
        tRawStart < 0 ? roundTime(tStart + tSpan) : tRawEnd
      );
      if (tEnd > maxEnd) maxEnd = tEnd;

      const shiftedBlink = tok.blink?.map((b) => {
        const bStart = Math.max(0, roundTime(b.start + deltaSec));
        const bSpan = Math.max(0.05, roundTime(b.end - b.start));
        const bEnd = Math.max(roundTime(bStart + 0.04), roundTime(bStart + bSpan));
        return {
          ...b,
          start: bStart,
          end: bEnd,
        };
      });

      return {
        ...tok,
        start: tStart,
        end: tEnd,
        ...(shiftedBlink ? { blink: shiftedBlink } : {}),
      };
    });

    return {
      ...scene,
      start,
      end,
      tokens: shiftedTokens,
    };
  });

  return {
    ...script,
    meta: {
      ...script.meta,
      duration: roundTime(Math.max(script.meta.duration, maxEnd)),
    },
    scenes: shiftedScenes,
  };
}

export function applyBackgroundTweak<K extends keyof BackgroundConfig>(
  script: OverlayScript,
  key: K,
  value: BackgroundConfig[K]
): OverlayScript {
  const nextScenes =
    key === 'glassFrame'
      ? script.scenes.map((sc) => {
          if (sc.glassFrame === undefined) return sc;
          const rest = { ...sc };
          delete rest.glassFrame;
          return rest;
        })
      : script.scenes;

  return {
    ...script,
    meta: {
      ...script.meta,
      background: {
        ...script.meta.background,
        [key]: value,
      },
    },
    scenes: nextScenes,
  };
}

export function loadStoredDraft(): StoredDraft | null {
  try {
    const raw = localStorage.getItem(DRAFT_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredDraft>;
    if (typeof parsed.jsonText === 'string' && parsed.jsonText.trim().length > 0) {
      return {
        presetId: typeof parsed.presetId === 'string' ? parsed.presetId : 'demo-overlay',
        jsonText: parsed.jsonText,
        savedAt: typeof parsed.savedAt === 'number' ? parsed.savedAt : Date.now(),
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function saveStoredDraft(presetId: string, jsonText: string): number {
  const savedAt = Date.now();
  try {
    const payload: StoredDraft = { presetId, jsonText, savedAt };
    localStorage.setItem(DRAFT_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage quota errors
  }
  return savedAt;
}

export function clearStoredDraft(): void {
  try {
    localStorage.removeItem(DRAFT_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}
