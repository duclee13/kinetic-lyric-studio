export type RenderMode = 'overlay' | 'aesthetic' | 'spotify';

export type BackgroundType = 'black' | 'transparent' | 'video';

export type ZoneType = 'full' | 'center' | 'left' | 'right';

export type FontRole =
  | 'condensed'
  | 'bold'
  | 'script'
  | 'serif'
  | 'cyber'
  | 'sketch'
  | 'rounded';

export type AnimInType =
  | 'pop'
  | 'fade'
  | 'scale-pop'
  | 'slide-up'
  | 'wipe-ltr'
  | 'glitch-wave'
  | 'rgb-split';

export type AnimOutType =
  | 'cut'
  | 'fade'
  | 'cross-fade'
  | 'letter-shatter'
  | 'whip-blur';

export type SceneTransitionIn =
  | 'none'
  | 'cross-fade'
  | 'whip-blur'
  | 'diagonal-slash'
  | 'flash';

export type TextAlignMode = 'left' | 'center' | 'right';

export type WordRevealMode = 'even' | 'custom';

export type WordRevealEffect = 'blur-fade' | 'pop-scale' | 'slide-up' | 'glow-surge';

export type WordRevealLayout = 'inline-center' | 'stack-vertical';

export interface WordByWordConfig {
  enabled: boolean;
  mode?: WordRevealMode;
  timings?: number[];
  wordDuration?: number;
  effect?: WordRevealEffect;
  layout?: WordRevealLayout;
  blurPx?: number;
}

export interface Cinema3DConfig {
  enabled: boolean;
  /** 3D camera sway & organic film wave intensity (0 .. 1.5, default 0.75) */
  intensity?: number;
  /** Multi-plane depth separation parallax (0 .. 1.5, default 0.7) */
  parallaxDepth?: number;
  /** Deterministic 35mm film grain amount (0 .. 1.0, default 0.2) */
  filmGrain?: number;
  /** Subtle anamorphic RGB lens edge shimmer (0 .. 1.5) */
  chromaticAberration?: number;
}

export interface BackgroundConfig {
  type: BackgroundType;
  starCount: number;
  starSpeedY: number;
  sparkles?: boolean;
  bottomLeftStar?: boolean;
  lightLeak?: boolean;
  glassFrame?: boolean;
  raindrops?: boolean;
  vignette?: boolean;
  cinema3d?: Cinema3DConfig;
  seed: number;
}

export interface SpotifyTrack {
  title: string;
  artist: string;
  coverColor?: string;
  durationLabel?: string;
}

export interface SpotifyConfig {
  playlistTitle?: string;
  playlist: SpotifyTrack[];
  activeIndex: number;
  scrollDuration: number;
  slashTransition?: boolean;
  unblurOutro?: boolean;
}

export interface OverlayMeta {
  title: string;
  mode: RenderMode;
  width: number;
  height: number;
  fps: number;
  duration: number;
  background: BackgroundConfig;
  cinema3d?: Cinema3DConfig;
  spotify?: SpotifyConfig;
}

export interface DualLayerConfig {
  bgText: string;
  bgColor: string;
  bgFontSize: number;
  bgOffsetY?: number;
}

export interface BlinkInterval {
  start: number;
  end: number;
  minOpacity: number;
}

export interface OverlayToken {
  id: string;
  text: string;
  subText?: string;
  start: number;
  end: number;
  fontRole: FontRole;
  fontSize: number;
  fontWeight?: number | string;
  italic?: boolean;
  scaleX?: number;
  letterSpacing?: number;
  x: number;
  y: number;
  align?: TextAlignMode;
  color?: string;
  glowColor?: string;
  glowBlur?: number;
  motionBlur?: boolean;
  wordStagger?: boolean;
  wordByWord?: WordByWordConfig;
  animIn: AnimInType;
  animInDuration?: number;
  animOut?: AnimOutType;
  animOutDuration?: number;
  dualLayer?: DualLayerConfig;
  blink?: BlinkInterval[];
}

export interface OverlayScene {
  id: string;
  zone: ZoneType;
  start: number;
  end: number;
  transitionIn?: SceneTransitionIn | string;
  glassFrame?: boolean;
  tokens: OverlayToken[];
}

export interface OverlayScript {
  meta: OverlayMeta;
  scenes: OverlayScene[];
}

export interface SchemaValidationError {
  path: string;
  message: string;
}

export type ValidationResult =
  | { valid: true; script: OverlayScript; errors: [] }
  | { valid: false; script?: undefined; errors: SchemaValidationError[] };

export const VALID_MODES: readonly RenderMode[] = ['overlay', 'aesthetic', 'spotify'];
export const VALID_BG_TYPES: readonly BackgroundType[] = ['black', 'transparent', 'video'];
export const VALID_ZONES: readonly ZoneType[] = ['full', 'center', 'left', 'right'];
export const VALID_FONT_ROLES: readonly FontRole[] = [
  'condensed',
  'bold',
  'script',
  'serif',
  'cyber',
  'sketch',
  'rounded',
];
export const VALID_ANIM_IN: readonly AnimInType[] = [
  'pop',
  'fade',
  'scale-pop',
  'slide-up',
  'wipe-ltr',
  'glitch-wave',
  'rgb-split',
];
export const VALID_ANIM_OUT: readonly AnimOutType[] = [
  'cut',
  'fade',
  'cross-fade',
  'letter-shatter',
  'whip-blur',
];
export const VALID_ALIGNS: readonly TextAlignMode[] = ['left', 'center', 'right'];
export const VALID_WORD_MODES: readonly WordRevealMode[] = ['even', 'custom'];
export const VALID_WORD_EFFECTS: readonly WordRevealEffect[] = [
  'blur-fade',
  'pop-scale',
  'slide-up',
  'glow-surge',
];
export const VALID_WORD_LAYOUTS: readonly WordRevealLayout[] = [
  'inline-center',
  'stack-vertical',
];

function isRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null && !Array.isArray(val);
}

function isFiniteNumber(val: unknown): val is number {
  return typeof val === 'number' && Number.isFinite(val);
}

function validateCinema3D(
  raw: unknown,
  pathPrefix: string,
  pushErr: (path: string, message: string) => void
): void {
  if (!isRecord(raw)) {
    pushErr(pathPrefix, 'cinema3d phải là một Object { enabled, intensity?, parallaxDepth?, filmGrain? }.');
    return;
  }
  if (typeof raw.enabled !== 'boolean') {
    pushErr(`${pathPrefix}.enabled`, 'enabled phải là boolean (true/false).');
  }
  if (raw.intensity !== undefined && (!isFiniteNumber(raw.intensity) || raw.intensity < 0 || raw.intensity > 3)) {
    pushErr(`${pathPrefix}.intensity`, 'intensity phải là số từ 0 đến 3 (khuyên dùng 0..1.5).');
  }
  if (
    raw.parallaxDepth !== undefined &&
    (!isFiniteNumber(raw.parallaxDepth) || raw.parallaxDepth < 0 || raw.parallaxDepth > 3)
  ) {
    pushErr(`${pathPrefix}.parallaxDepth`, 'parallaxDepth phải là số từ 0 đến 3 (khuyên dùng 0..1.5).');
  }
  if (raw.filmGrain !== undefined && (!isFiniteNumber(raw.filmGrain) || raw.filmGrain < 0 || raw.filmGrain > 1)) {
    pushErr(`${pathPrefix}.filmGrain`, 'filmGrain phải là số từ 0 đến 1.');
  }
  if (
    raw.chromaticAberration !== undefined &&
    (!isFiniteNumber(raw.chromaticAberration) ||
      raw.chromaticAberration < 0 ||
      raw.chromaticAberration > 3)
  ) {
    pushErr(`${pathPrefix}.chromaticAberration`, 'chromaticAberration phải là số từ 0 đến 3.');
  }
}

export function validateOverlayScript(raw: unknown): ValidationResult {
  const errors: SchemaValidationError[] = [];
  const pushErr = (path: string, message: string) => {
    errors.push({ path, message });
  };

  if (!isRecord(raw)) {
    return {
      valid: false,
      errors: [{ path: '$', message: 'Script gốc phải là một JSON Object hợp lệ.' }],
    };
  }

  // 1. Validate meta
  const meta = raw.meta;
  if (!isRecord(meta)) {
    pushErr('meta', 'Thiếu đối tượng "meta" cấu hình video.');
  } else {
    if (typeof meta.title !== 'string' || meta.title.trim().length === 0) {
      pushErr('meta.title', 'Phải là chuỗi không rỗng.');
    }

    if (typeof meta.mode !== 'string' || !VALID_MODES.includes(meta.mode as RenderMode)) {
      pushErr(
        'meta.mode',
        `Chế độ không hợp lệ (${String(meta.mode)}). Chỉ chấp nhận: ${VALID_MODES.join(', ')}.`
      );
    }

    if (!isFiniteNumber(meta.width) || meta.width < 120 || meta.width > 7680) {
      pushErr('meta.width', 'Chiều rộng (width) phải là số từ 120 đến 7680.');
    }

    if (!isFiniteNumber(meta.height) || meta.height < 120 || meta.height > 7680) {
      pushErr('meta.height', 'Chiều cao (height) phải là số từ 120 đến 7680.');
    }

    if (!isFiniteNumber(meta.fps) || meta.fps < 1 || meta.fps > 120) {
      pushErr('meta.fps', 'FPS phải là số từ 1 đến 120 (khuyên dùng 30 hoặc 60).');
    }

    if (!isFiniteNumber(meta.duration) || meta.duration <= 0 || meta.duration > 3600) {
      pushErr('meta.duration', 'Thời lượng (duration) phải là số dương (giây), tối đa 3600s.');
    }

    if (meta.cinema3d !== undefined) {
      validateCinema3D(meta.cinema3d, 'meta.cinema3d', pushErr);
    }

    const bg = meta.background;
    if (!isRecord(bg)) {
      pushErr('meta.background', 'Thiếu cấu hình "meta.background".');
    } else {
      if (typeof bg.type !== 'string' || !VALID_BG_TYPES.includes(bg.type as BackgroundType)) {
        pushErr(
          'meta.background.type',
          `Loại nền không hợp lệ (${String(bg.type)}). Chấp nhận: ${VALID_BG_TYPES.join(', ')}.`
        );
      }
      if (!isFiniteNumber(bg.starCount) || bg.starCount < 0 || bg.starCount > 2000) {
        pushErr('meta.background.starCount', 'starCount phải là số từ 0 đến 2000.');
      }
      if (!isFiniteNumber(bg.starSpeedY)) {
        pushErr('meta.background.starSpeedY', 'starSpeedY phải là số (vd: -8.5).');
      }
      if (!isFiniteNumber(bg.seed)) {
        pushErr('meta.background.seed', 'seed phải là số nguyên để giữ hiệu ứng deterministic.');
      }
      const optBools = [
        'sparkles',
        'bottomLeftStar',
        'lightLeak',
        'glassFrame',
        'raindrops',
        'vignette',
      ] as const;
      for (const key of optBools) {
        if (bg[key] !== undefined && typeof bg[key] !== 'boolean') {
          pushErr(`meta.background.${key}`, `Trường "${key}" phải là boolean (true/false).`);
        }
      }
      if (bg.cinema3d !== undefined) {
        validateCinema3D(bg.cinema3d, 'meta.background.cinema3d', pushErr);
      }
    }

    // Validate spotify section if mode === 'spotify' or if spotify object is present
    if (meta.mode === 'spotify' || meta.spotify !== undefined) {
      const sp = meta.spotify;
      if (!isRecord(sp)) {
        if (meta.mode === 'spotify') {
          pushErr('meta.spotify', 'Chế độ "spotify" bắt buộc phải khai báo "meta.spotify".');
        }
      } else {
        if (!Array.isArray(sp.playlist) || sp.playlist.length === 0) {
          pushErr('meta.spotify.playlist', 'playlist phải là mảng có ít nhất 1 bài hát.');
        } else {
          sp.playlist.forEach((item, idx) => {
            if (!isRecord(item)) {
              pushErr(`meta.spotify.playlist[${idx}]`, 'Mỗi bài hát phải là một Object.');
              return;
            }
            if (typeof item.title !== 'string' || item.title.trim().length === 0) {
              pushErr(`meta.spotify.playlist[${idx}].title`, 'Thiếu tên bài hát (title).');
            }
            if (typeof item.artist !== 'string' || item.artist.trim().length === 0) {
              pushErr(`meta.spotify.playlist[${idx}].artist`, 'Thiếu tên nghệ sĩ (artist).');
            }
            if (item.coverColor !== undefined && typeof item.coverColor !== 'string') {
              pushErr(`meta.spotify.playlist[${idx}].coverColor`, 'coverColor phải là chuỗi mã màu.');
            }
          });

          if (
            !isFiniteNumber(sp.activeIndex) ||
            !Number.isInteger(sp.activeIndex) ||
            sp.activeIndex < 0 ||
            sp.activeIndex >= sp.playlist.length
          ) {
            pushErr(
              'meta.spotify.activeIndex',
              `activeIndex phải là số nguyên từ 0 đến ${sp.playlist.length - 1}.`
            );
          }
        }

        if (!isFiniteNumber(sp.scrollDuration) || sp.scrollDuration < 0) {
          pushErr('meta.spotify.scrollDuration', 'scrollDuration phải là số >= 0 (giây).');
        }
        if (sp.slashTransition !== undefined && typeof sp.slashTransition !== 'boolean') {
          pushErr('meta.spotify.slashTransition', 'slashTransition phải là boolean.');
        }
        if (sp.unblurOutro !== undefined && typeof sp.unblurOutro !== 'boolean') {
          pushErr('meta.spotify.unblurOutro', 'unblurOutro phải là boolean.');
        }
      }
    }
  }

  // 2. Validate scenes[]
  if (!Array.isArray(raw.scenes)) {
    pushErr('scenes', 'Trường "scenes" phải là một mảng các cảnh.');
  } else {
    raw.scenes.forEach((scene, sIdx) => {
      const sPath = `scenes[${sIdx}]`;
      if (!isRecord(scene)) {
        pushErr(sPath, 'Mỗi scene phải là một Object.');
        return;
      }

      if (typeof scene.id !== 'string' || scene.id.trim().length === 0) {
        pushErr(`${sPath}.id`, 'Thiếu id của scene.');
      }

      if (typeof scene.zone !== 'string' || !VALID_ZONES.includes(scene.zone as ZoneType)) {
        pushErr(
          `${sPath}.zone`,
          `Zone "${String(scene.zone)}" không hợp lệ. Chấp nhận: ${VALID_ZONES.join(', ')}.`
        );
      }

      if (!isFiniteNumber(scene.start) || scene.start < 0) {
        pushErr(`${sPath}.start`, 'start phải là số >= 0.');
      }
      if (!isFiniteNumber(scene.end) || (isFiniteNumber(scene.start) && scene.end <= scene.start)) {
        pushErr(`${sPath}.end`, 'end phải lớn hơn start.');
      }

      if (!Array.isArray(scene.tokens)) {
        pushErr(`${sPath}.tokens`, 'tokens phải là một mảng.');
        return;
      }

      scene.tokens.forEach((tok, tIdx) => {
        const tPath = `${sPath}.tokens[${tIdx}]`;
        if (!isRecord(tok)) {
          pushErr(tPath, 'Mỗi token phải là một Object.');
          return;
        }

        if (typeof tok.id !== 'string' || tok.id.trim().length === 0) {
          pushErr(`${tPath}.id`, 'Thiếu id của token.');
        }
        if (typeof tok.text !== 'string') {
          pushErr(`${tPath}.text`, 'text phải là chuỗi ký tự.');
        }
        if (tok.subText !== undefined && typeof tok.subText !== 'string') {
          pushErr(`${tPath}.subText`, 'subText phải là chuỗi ký tự.');
        }

        if (!isFiniteNumber(tok.start) || tok.start < 0) {
          pushErr(`${tPath}.start`, 'start phải là số >= 0.');
        }
        if (!isFiniteNumber(tok.end) || (isFiniteNumber(tok.start) && tok.end <= tok.start)) {
          pushErr(`${tPath}.end`, 'end phải lớn hơn start.');
        }

        if (
          typeof tok.fontRole !== 'string' ||
          !VALID_FONT_ROLES.includes(tok.fontRole as FontRole)
        ) {
          pushErr(
            `${tPath}.fontRole`,
            `fontRole "${String(tok.fontRole)}" không hợp lệ. Chấp nhận: ${VALID_FONT_ROLES.join(', ')}.`
          );
        }

        if (!isFiniteNumber(tok.fontSize) || tok.fontSize <= 0 || tok.fontSize > 600) {
          pushErr(`${tPath}.fontSize`, 'fontSize phải là số dương (1..600).');
        }

        if (!isFiniteNumber(tok.x)) {
          pushErr(`${tPath}.x`, 'Tọa độ x phải là số (chuẩn hóa 0..1 hoặc pixel).');
        }
        if (!isFiniteNumber(tok.y)) {
          pushErr(`${tPath}.y`, 'Tọa độ y phải là số (chuẩn hóa 0..1 hoặc pixel).');
        }

        if (
          tok.align !== undefined &&
          (typeof tok.align !== 'string' || !VALID_ALIGNS.includes(tok.align as TextAlignMode))
        ) {
          pushErr(`${tPath}.align`, 'align chỉ nhận: left, center, right.');
        }

        if (
          typeof tok.animIn !== 'string' ||
          !VALID_ANIM_IN.includes(tok.animIn as AnimInType)
        ) {
          pushErr(
            `${tPath}.animIn`,
            `animIn "${String(tok.animIn)}" không hợp lệ. Chấp nhận: ${VALID_ANIM_IN.join(', ')}.`
          );
        }

        if (
          tok.animInDuration !== undefined &&
          (!isFiniteNumber(tok.animInDuration) || tok.animInDuration < 0)
        ) {
          pushErr(`${tPath}.animInDuration`, 'animInDuration phải là số >= 0.');
        }

        if (
          tok.animOut !== undefined &&
          (typeof tok.animOut !== 'string' || !VALID_ANIM_OUT.includes(tok.animOut as AnimOutType))
        ) {
          pushErr(
            `${tPath}.animOut`,
            `animOut "${String(tok.animOut)}" không hợp lệ. Chấp nhận: ${VALID_ANIM_OUT.join(', ')}.`
          );
        }

        if (
          tok.animOutDuration !== undefined &&
          (!isFiniteNumber(tok.animOutDuration) || tok.animOutDuration < 0)
        ) {
          pushErr(`${tPath}.animOutDuration`, 'animOutDuration phải là số >= 0.');
        }

        if (tok.wordByWord !== undefined) {
          const wbw = tok.wordByWord;
          if (!isRecord(wbw)) {
            pushErr(`${tPath}.wordByWord`, 'wordByWord phải là Object { enabled, ... }.');
          } else {
            if (typeof wbw.enabled !== 'boolean') {
              pushErr(`${tPath}.wordByWord.enabled`, 'enabled phải là boolean.');
            }
            if (
              wbw.mode !== undefined &&
              (typeof wbw.mode !== 'string' || !VALID_WORD_MODES.includes(wbw.mode as WordRevealMode))
            ) {
              pushErr(
                `${tPath}.wordByWord.mode`,
                `mode chỉ chấp nhận: ${VALID_WORD_MODES.join(', ')}.`
              );
            }
            if (wbw.timings !== undefined) {
              if (
                !Array.isArray(wbw.timings) ||
                wbw.timings.some((n) => !isFiniteNumber(n) || n < 0)
              ) {
                pushErr(`${tPath}.wordByWord.timings`, 'timings phải là mảng các số >= 0.');
              }
            }
            if (
              wbw.wordDuration !== undefined &&
              (!isFiniteNumber(wbw.wordDuration) || wbw.wordDuration <= 0 || wbw.wordDuration > 5)
            ) {
              pushErr(`${tPath}.wordByWord.wordDuration`, 'wordDuration phải là số dương (0..5s).');
            }
            if (
              wbw.effect !== undefined &&
              (typeof wbw.effect !== 'string' ||
                !VALID_WORD_EFFECTS.includes(wbw.effect as WordRevealEffect))
            ) {
              pushErr(
                `${tPath}.wordByWord.effect`,
                `effect chỉ chấp nhận: ${VALID_WORD_EFFECTS.join(', ')}.`
              );
            }
            if (
              wbw.layout !== undefined &&
              (typeof wbw.layout !== 'string' ||
                !VALID_WORD_LAYOUTS.includes(wbw.layout as WordRevealLayout))
            ) {
              pushErr(
                `${tPath}.wordByWord.layout`,
                `layout chỉ chấp nhận: ${VALID_WORD_LAYOUTS.join(', ')}.`
              );
            }
            if (
              wbw.blurPx !== undefined &&
              (!isFiniteNumber(wbw.blurPx) || wbw.blurPx < 0 || wbw.blurPx > 40)
            ) {
              pushErr(`${tPath}.wordByWord.blurPx`, 'blurPx phải là số từ 0 đến 40.');
            }
          }
        }

        if (tok.dualLayer !== undefined) {
          if (!isRecord(tok.dualLayer)) {
            pushErr(`${tPath}.dualLayer`, 'dualLayer phải là Object { bgText, bgColor, bgFontSize }.');
          } else {
            if (typeof tok.dualLayer.bgText !== 'string') {
              pushErr(`${tPath}.dualLayer.bgText`, 'bgText phải là chuỗi không dấu lớp dưới.');
            }
            if (typeof tok.dualLayer.bgColor !== 'string') {
              pushErr(`${tPath}.dualLayer.bgColor`, 'bgColor phải là chuỗi mã màu.');
            }
            if (!isFiniteNumber(tok.dualLayer.bgFontSize) || tok.dualLayer.bgFontSize <= 0) {
              pushErr(`${tPath}.dualLayer.bgFontSize`, 'bgFontSize phải là số dương.');
            }
          }
        }

        if (tok.blink !== undefined) {
          if (!Array.isArray(tok.blink)) {
            pushErr(`${tPath}.blink`, 'blink phải là mảng các khoảng nháy { start, end, minOpacity }.');
          } else {
            tok.blink.forEach((b, bIdx) => {
              const bPath = `${tPath}.blink[${bIdx}]`;
              if (!isRecord(b)) {
                pushErr(bPath, 'Phần tử blink phải là Object.');
                return;
              }
              if (!isFiniteNumber(b.start) || !isFiniteNumber(b.end) || b.end <= b.start) {
                pushErr(bPath, 'blink cần start < end hợp lệ.');
              }
              if (!isFiniteNumber(b.minOpacity) || b.minOpacity < 0 || b.minOpacity > 1) {
                pushErr(`${bPath}.minOpacity`, 'minOpacity phải nằm trong khoảng 0..1.');
              }
            });
          }
        }
      });
    });
  }

  if (errors.length > 0) {
    return { valid: false, errors };
  }

  return {
    valid: true,
    script: raw as unknown as OverlayScript,
    errors: [],
  };
}

export function parseAndValidateScriptJson(jsonText: string): ValidationResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      valid: false,
      errors: [{ path: 'JSON Syntax', message: `Lỗi cú pháp JSON: ${msg}` }],
    };
  }
  return validateOverlayScript(parsed);
}
