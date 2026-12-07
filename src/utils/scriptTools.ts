import type {
  BackgroundConfig,
  Cinema3DConfig,
  OverlayScript,
} from '../types/overlay';

const DRAFT_STORAGE_KEY = 'kls_draft_v1';

export interface StoredDraft {
  presetId: string;
  jsonText: string;
  savedAt: number;
}

export const DEFAULT_CINEMA_3D: Required<
  Pick<Cinema3DConfig, 'enabled' | 'intensity' | 'parallaxDepth' | 'filmGrain'>
> = {
  enabled: false,
  intensity: 0.75,
  parallaxDepth: 0.7,
  filmGrain: 0.2,
};

function roundTime(val: number): number {
  return Math.round(val * 100) / 100;
}

/**
 * Globally shifts all scene, token, blink, and absolute wordByWord.timings timestamps by deltaSec.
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

      let shiftedWbw = tok.wordByWord;
      if (
        tok.wordByWord &&
        tok.wordByWord.mode === 'custom' &&
        Array.isArray(tok.wordByWord.timings) &&
        tok.wordByWord.timings.length > 0
      ) {
        const isAbsolute = tok.wordByWord.timings[0] >= tok.start - 0.05;
        if (isAbsolute) {
          shiftedWbw = {
            ...tok.wordByWord,
            timings: tok.wordByWord.timings.map((tm) => Math.max(0, roundTime(tm + deltaSec))),
          };
        }
      }

      return {
        ...tok,
        start: tStart,
        end: tEnd,
        ...(shiftedBlink ? { blink: shiftedBlink } : {}),
        ...(shiftedWbw ? { wordByWord: shiftedWbw } : {}),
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

export function getResolvedCinema3D(script: OverlayScript) {
  const src = script.meta.background.cinema3d ?? script.meta.cinema3d;
  return {
    enabled: Boolean(src?.enabled),
    intensity: src?.intensity ?? DEFAULT_CINEMA_3D.intensity,
    parallaxDepth: src?.parallaxDepth ?? DEFAULT_CINEMA_3D.parallaxDepth,
    filmGrain: src?.filmGrain ?? DEFAULT_CINEMA_3D.filmGrain,
  };
}

export function applyCinema3DTweak(
  script: OverlayScript,
  patch: Partial<Cinema3DConfig>
): OverlayScript {
  const current = getResolvedCinema3D(script);
  const nextCinema: Cinema3DConfig = {
    ...current,
    ...patch,
  };
  // Automatically enable cinema3d when the user adjusts its sliders above 0
  if (
    patch.enabled === undefined &&
    ((patch.intensity !== undefined && patch.intensity > 0) ||
      (patch.parallaxDepth !== undefined && patch.parallaxDepth > 0) ||
      (patch.filmGrain !== undefined && patch.filmGrain > 0))
  ) {
    nextCinema.enabled = true;
  }

  return {
    ...script,
    meta: {
      ...script.meta,
      background: {
        ...script.meta.background,
        cinema3d: nextCinema,
      },
    },
  };
}

export function isGlobalWordByWordEnabled(script: OverlayScript): boolean {
  let multiWordCount = 0;
  let enabledCount = 0;

  for (const scene of script.scenes) {
    for (const tok of scene.tokens) {
      const words = tok.text.trim().split(/\s+/).filter(Boolean);
      if (words.length >= 2) {
        multiWordCount++;
        if (tok.wordByWord?.enabled || (tok.wordStagger && tok.wordByWord?.enabled !== false)) {
          enabledCount++;
        }
      }
    }
  }
  return multiWordCount > 0 && enabledCount >= Math.ceil(multiWordCount * 0.5);
}

export function toggleGlobalWordByWord(script: OverlayScript, enable: boolean): OverlayScript {
  const nextScenes = script.scenes.map((scene) => ({
    ...scene,
    tokens: scene.tokens.map((tok) => {
      const words = tok.text.trim().split(/\s+/).filter(Boolean);
      if (words.length < 2) return tok;

      if (enable) {
        return {
          ...tok,
          wordByWord: {
            mode: 'even' as const,
            wordDuration: 0.18,
            effect: script.meta.mode === 'spotify' ? ('glow-surge' as const) : ('blur-fade' as const),
            layout: 'inline-center' as const,
            blurPx: 6,
            ...tok.wordByWord,
            enabled: true,
          },
        };
      }

      const nextTok = { ...tok };
      if (nextTok.wordStagger) {
        nextTok.wordStagger = false;
      }
      if (nextTok.wordByWord) {
        nextTok.wordByWord = {
          ...nextTok.wordByWord,
          enabled: false,
        };
      }
      return nextTok;
    }),
  }));

  return {
    ...script,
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
