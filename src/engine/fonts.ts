import type { FontRole } from '../types/overlay';

export interface FontRoleDefinition {
  family: string;
  defaultWeight: number;
}

export const FONT_ROLE_MAP: Record<FontRole, FontRoleDefinition> = {
  condensed: {
    family: '"Oswald", sans-serif',
    defaultWeight: 300,
  },
  bold: {
    family: '"Be Vietnam Pro", "Oswald", sans-serif',
    defaultWeight: 800,
  },
  script: {
    family: '"Dancing Script", "Great Vibes", cursive',
    defaultWeight: 700,
  },
  serif: {
    family: '"Playfair Display", "Cormorant Garamond", serif',
    defaultWeight: 600,
  },
  cyber: {
    family: '"Chakra Petch", "Syne", sans-serif',
    defaultWeight: 700,
  },
  sketch: {
    family: '"Amatic SC", "Architects Daughter", cursive',
    defaultWeight: 700,
  },
  rounded: {
    family: '"Quicksand", "Nunito", sans-serif',
    defaultWeight: 700,
  },
};

export const DUAL_LAYER_SCRIPT_FAMILY = '"Great Vibes", "Dancing Script", cursive';
export const UI_SANS_FAMILY = '"Be Vietnam Pro", sans-serif';

const PRELOAD_FONT_SPECS = [
  '200 32px "Oswald"',
  '300 32px "Oswald"',
  '700 32px "Oswald"',
  '400 24px "Be Vietnam Pro"',
  '700 32px "Be Vietnam Pro"',
  '800 32px "Be Vietnam Pro"',
  '700 36px "Dancing Script"',
  '400 42px "Great Vibes"',
  '600 32px "Playfair Display"',
  'italic 400 32px "Playfair Display"',
  '600 32px "Cormorant Garamond"',
  '700 32px "Chakra Petch"',
  'italic 700 32px "Chakra Petch"',
  '800 32px "Syne"',
  '700 36px "Amatic SC"',
  '400 28px "Architects Daughter"',
  '700 32px "Quicksand"',
  '800 32px "Nunito"',
];

export function buildCanvasFont(
  role: FontRole,
  sizePx: number,
  weight?: number | string,
  italic?: boolean
): string {
  const def = FONT_ROLE_MAP[role] ?? FONT_ROLE_MAP.bold;
  const w = weight ?? def.defaultWeight;
  const style = italic ? 'italic ' : '';
  return `${style}${w} ${Math.max(1, sizePx).toFixed(2)}px ${def.family}`;
}

export async function preloadAllFonts(timeoutMs = 8000): Promise<void> {
  if (typeof document === 'undefined' || !('fonts' in document)) {
    return;
  }

  const sampleVietnamese = 'Đêm Mưa Thành Phố Ấẫệứợ 0123';
  const loadTask = (async () => {
    await Promise.allSettled(
      PRELOAD_FONT_SPECS.map((spec) => document.fonts.load(spec, sampleVietnamese))
    );
    await document.fonts.ready;
  })();

  const timeoutTask = new Promise<void>((resolve) => {
    setTimeout(resolve, timeoutMs);
  });

  await Promise.race([loadTask, timeoutTask]);
}
