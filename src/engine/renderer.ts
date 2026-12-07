import type {
  BeatBlurConfig,
  Cinema3DConfig,
  FilmScanWaveConfig,
  FontRole,
  OverlayScene,
  OverlayScript,
  OverlayToken,
  SpotifyTrack,
  TextAlignMode,
  WordByWordConfig,
} from '../types/overlay';
import {
  buildCanvasFont,
  DUAL_LAYER_SCRIPT_FAMILY,
  UI_SANS_FAMILY,
} from './fonts';
import {
  clamp,
  createSeededRandom,
  easeInCubic,
  easeOutBack,
  easeOutCubic,
  easeOutQuart,
  hashString,
  hexToRgba,
  lerp,
  smoothstep,
} from './prng';

export interface RendererOptions {
  /** When true, skips opaque background fill so headless PNG frames carry pure RGBA alpha for FFmpeg overlay. */
  transparentComposite?: boolean;
  /** Optional local preview HTMLVideoElement or HTMLImageElement background for aesthetic/video mode. */
  externalBgSource?: HTMLVideoElement | HTMLImageElement | null;
}

interface ResolvedCinema3D {
  enabled: boolean;
  intensity: number;
  parallaxDepth: number;
  filmGrain: number;
  chromaticAberration: number;
}

interface ResolvedFilmScanWave {
  enabled: boolean;
  bandHeight: number;
  speedY: number;
  amplitudeX: number;
  frequency: number;
  phaseSpeed: number;
  bandCount: number;
  cornerStar: boolean;
}

interface ResolvedBeatBlur {
  enabled: boolean;
  beats: number[];
  bpm: number | null;
  offset: number;
  strength: number;
  angleDeg: number;
  decay: number;
  zoomPunch: number;
  onSceneStart: boolean;
}

interface CinemaCameraState {
  active: boolean;
  intensity: number;
  parallaxDepth: number;
  chromaticPx: number;
  swayX: number;
  swayY: number;
  rollRad: number;
  skewX: number;
  skewY: number;
  zoom: number;
}

interface StarParticle {
  x0: number;
  y0: number;
  radius: number;
  baseAlpha: number;
  speedMult: number;
  driftX: number;
  twinkleFreq: number;
  twinklePhase: number;
  depth: number;
}

interface SparkleDiamond {
  x0: number;
  y0: number;
  size: number;
  vx: number;
  vy: number;
  pulseFreq: number;
  pulsePhase: number;
  rotPhase: number;
  rotSpeed: number;
  paletteIdx: number;
}

interface BokehOrb {
  x0: number;
  y0: number;
  radius: number;
  vx: number;
  vy: number;
  color: string;
  alpha: number;
}

interface RainBead {
  x0: number;
  y0: number;
  rx: number;
  ry: number;
  tilt: number;
  alpha: number;
  driftY: number;
  shimmerPhase: number;
}

interface RainStreak {
  x0: number;
  y0: number;
  length: number;
  width: number;
  speedY: number;
  wobbleAmp: number;
  wobbleFreq: number;
  alpha: number;
}

const SPARKLE_PALETTE = ['#FFFFFF', '#FFD6A5', '#BDE0FE', '#FFC6FF', '#CAFFBF'];
const CORNER_STAR_PALETTE = [
  { fill: '#FF5E9C', glow: '#FF2A7A' },
  { fill: '#FFB347', glow: '#FF7A1A' },
  { fill: '#5CE1E6', glow: '#00C2FF' },
  { fill: '#C8F7DC', glow: '#5EEAD4' },
];

function splitGraphemes(text: string): string[] {
  const normalized = text.normalize('NFC');
  if (typeof Intl !== 'undefined' && 'Segmenter' in Intl) {
    const seg = new Intl.Segmenter('vi', { granularity: 'grapheme' });
    return Array.from(seg.segment(normalized), (s) => s.segment);
  }
  return Array.from(normalized);
}

function roundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const radius = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

export class KineticRenderer {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private script: OverlayScript;
  private width: number;
  private height: number;
  private options: RendererOptions;

  private fxCanvas: HTMLCanvasElement;
  private fxCtx: CanvasRenderingContext2D;
  private spotifyCanvas: HTMLCanvasElement;
  private spotifyCtx: CanvasRenderingContext2D;
  private grainTiles: HTMLCanvasElement[] = [];

  private stars: StarParticle[] = [];
  private sparkles: SparkleDiamond[] = [];
  private bokehOrbs: BokehOrb[] = [];
  private rainBeads: RainBead[] = [];
  private rainStreaks: RainStreak[] = [];
  private camPhases: [number, number, number] = [0.4, 1.9, 3.7];

  constructor(
    canvas: HTMLCanvasElement,
    script: OverlayScript,
    width?: number,
    height?: number,
    options: RendererOptions = {}
  ) {
    this.canvas = canvas;
    const context = canvas.getContext('2d', { alpha: true });
    if (!context) {
      throw new Error('Không thể khởi tạo Canvas 2D context.');
    }
    this.ctx = context;
    this.script = script;
    this.width = width ?? script.meta.width;
    this.height = height ?? script.meta.height;
    this.options = options;

    this.fxCanvas = document.createElement('canvas');
    const fxContext = this.fxCanvas.getContext('2d', { alpha: true });
    if (!fxContext) {
      throw new Error('Không thể tạo offscreen FX canvas.');
    }
    this.fxCtx = fxContext;

    this.spotifyCanvas = document.createElement('canvas');
    const spContext = this.spotifyCanvas.getContext('2d', { alpha: false });
    if (!spContext) {
      throw new Error('Không thể tạo offscreen Spotify canvas.');
    }
    this.spotifyCtx = spContext;

    this.resize(this.width, this.height);
    this.rebuildParticles();
  }

  public setOptions(options: Partial<RendererOptions>): void {
    this.options = { ...this.options, ...options };
  }

  public updateScript(script: OverlayScript, width?: number, height?: number): void {
    const nextW = width ?? this.width;
    const nextH = height ?? this.height;
    this.script = script;
    if (nextW !== this.width || nextH !== this.height) {
      this.resize(nextW, nextH);
    }
    this.rebuildParticles();
  }

  public resize(width: number, height: number): void {
    this.width = Math.max(1, Math.round(width));
    this.height = Math.max(1, Math.round(height));
    if (this.canvas.width !== this.width || this.canvas.height !== this.height) {
      this.canvas.width = this.width;
      this.canvas.height = this.height;
    }
    this.fxCanvas.width = this.width;
    this.fxCanvas.height = this.height;
    this.spotifyCanvas.width = this.width;
    this.spotifyCanvas.height = this.height;
  }

  private rebuildParticles(): void {
    const bg = this.script.meta.background;
    const seed = bg.seed || 2026;
    const rand = createSeededRandom(seed);

    // Seeded harmonic camera phases for deterministic 3D cinema sway
    this.camPhases = [rand() * Math.PI * 2, rand() * Math.PI * 2, rand() * Math.PI * 2];

    // 1. Deterministic stars / dust particles with depth attribute for 3D parallax
    const starTotal = clamp(Math.round(bg.starCount), 0, 1200);
    this.stars = [];
    for (let i = 0; i < starTotal; i++) {
      this.stars.push({
        x0: rand(),
        y0: rand(),
        radius: 0.7 + Math.pow(rand(), 1.8) * 2.1,
        baseAlpha: 0.2 + rand() * 0.72,
        speedMult: 0.68 + rand() * 0.68,
        driftX: (rand() - 0.5) * 3.8,
        twinkleFreq: 0.9 + rand() * 2.4,
        twinklePhase: rand() * Math.PI * 2,
        depth: 0.4 + rand() * 1.4,
      });
    }

    // 2. Sparkle diamonds (4-pointed stars)
    this.sparkles = [];
    const sparkleCount = bg.sparkles ? 18 : 0;
    for (let i = 0; i < sparkleCount; i++) {
      this.sparkles.push({
        x0: 0.06 + rand() * 0.88,
        y0: 0.08 + rand() * 0.84,
        size: 5 + Math.pow(rand(), 1.5) * 9,
        vx: (rand() - 0.5) * 6,
        vy: -4 - rand() * 8,
        pulseFreq: 1.2 + rand() * 2.1,
        pulsePhase: rand() * Math.PI * 2,
        rotPhase: (rand() - 0.5) * 0.35,
        rotSpeed: (rand() - 0.5) * 0.4,
        paletteIdx: Math.floor(rand() * SPARKLE_PALETTE.length),
      });
    }

    // 3. Soft twilight bokeh orbs for aesthetic default preview backdrop
    const bokehColors = ['#FF5E7E', '#FF9E5E', '#4F7CAC', '#7B5EA7', '#38BDF8'];
    this.bokehOrbs = [];
    for (let i = 0; i < 9; i++) {
      this.bokehOrbs.push({
        x0: rand(),
        y0: rand(),
        radius: 55 + rand() * 95,
        vx: (rand() - 0.5) * 9,
        vy: -3 - rand() * 6,
        color: bokehColors[i % bokehColors.length],
        alpha: 0.07 + rand() * 0.08,
      });
    }

    // 4. Raindrops & sliding streaks on frosted glass
    this.rainBeads = [];
    this.rainStreaks = [];
    if (bg.raindrops || this.script.meta.mode === 'spotify') {
      for (let i = 0; i < 62; i++) {
        const rx = 2.0 + Math.pow(rand(), 1.9) * 5.2;
        this.rainBeads.push({
          x0: rand(),
          y0: rand(),
          rx,
          ry: rx * (1.12 + rand() * 0.36),
          tilt: (rand() - 0.5) * 0.22,
          alpha: 0.35 + rand() * 0.48,
          driftY: 0.6 + Math.pow(rand(), 2.2) * 3.5,
          shimmerPhase: rand() * Math.PI * 2,
        });
      }
      for (let i = 0; i < 16; i++) {
        this.rainStreaks.push({
          x0: 0.04 + rand() * 0.92,
          y0: rand(),
          length: 48 + rand() * 110,
          width: 1.2 + rand() * 2.0,
          speedY: 16 + rand() * 28,
          wobbleAmp: 1.2 + rand() * 2.6,
          wobbleFreq: 2.0 + rand() * 3.5,
          alpha: 0.16 + rand() * 0.22,
        });
      }
    }

    // 5. Pre-generate 4 deterministic 128x128 35mm analog film grain tiles (fast tiled pattern)
    this.buildFilmGrainTiles(seed ^ 0x9e3779b9);
  }

  private buildFilmGrainTiles(grainSeed: number): void {
    if (typeof document === 'undefined') return;
    const size = 128;
    this.grainTiles = [];

    for (let k = 0; k < 4; k++) {
      const tile = document.createElement('canvas');
      tile.width = size;
      tile.height = size;
      const gCtx = tile.getContext('2d');
      if (!gCtx) continue;

      const img = gCtx.createImageData(size, size);
      const data = img.data;
      const r = createSeededRandom(grainSeed + k * 7919);

      for (let p = 0; p < data.length; p += 4) {
        // Approximate Gaussian-like organic silver halide grain distribution
        const sample = (r() + r() + r()) / 3;
        const lum = Math.round(sample * 255);
        data[p] = lum;
        data[p + 1] = lum;
        data[p + 2] = lum;
        data[p + 3] = Math.round(Math.abs(sample - 0.5) * 2 * 220);
      }

      gCtx.putImageData(img, 0, 0);
      this.grainTiles.push(tile);
    }
  }

  private resolveCinema3D(): ResolvedCinema3D {
    const raw: Cinema3DConfig | undefined =
      this.script.meta.background.cinema3d ?? this.script.meta.cinema3d;
    if (!raw || !raw.enabled) {
      return {
        enabled: false,
        intensity: 0,
        parallaxDepth: 0,
        filmGrain: 0,
        chromaticAberration: 0,
      };
    }

    const intensity = clamp(raw.intensity ?? 0.75, 0, 3);
    const parallaxDepth = clamp(raw.parallaxDepth ?? 0.7, 0, 3);
    const filmGrain = clamp(raw.filmGrain ?? 0.2, 0, 1);
    const chromaticAberration = clamp(raw.chromaticAberration ?? intensity * 0.75, 0, 3);

    return {
      enabled: true,
      intensity,
      parallaxDepth,
      filmGrain,
      chromaticAberration,
    };
  }

  private resolveFilmScanWave(): ResolvedFilmScanWave {
    const raw: FilmScanWaveConfig | undefined =
      this.script.meta.filmScanWave ?? this.script.meta.background.filmScanWave;
    if (!raw || !raw.enabled) {
      return {
        enabled: false,
        bandHeight: 20,
        speedY: 58,
        amplitudeX: 48,
        frequency: 0.42,
        phaseSpeed: 16,
        bandCount: 2,
        cornerStar: true,
      };
    }

    return {
      enabled: true,
      bandHeight: clamp(raw.bandHeight ?? 20, 2, 400),
      speedY: raw.speedY ?? 58,
      amplitudeX: clamp(raw.amplitudeX ?? 48, 0, 300),
      frequency: clamp(raw.frequency ?? 0.42, 0.02, 5),
      phaseSpeed: raw.phaseSpeed ?? 16,
      bandCount: clamp(Math.round(raw.bandCount ?? 2), 1, 4),
      cornerStar: raw.cornerStar ?? true,
    };
  }

  private resolveBeatBlur(): ResolvedBeatBlur {
    const raw: BeatBlurConfig | undefined =
      this.script.meta.beatBlur ?? this.script.meta.background.beatBlur;
    if (!raw || !raw.enabled) {
      return {
        enabled: false,
        beats: [],
        bpm: null,
        offset: 0,
        strength: 26,
        angleDeg: 0,
        decay: 0.22,
        zoomPunch: 0.035,
        onSceneStart: true,
      };
    }

    return {
      enabled: true,
      beats: Array.isArray(raw.beats) ? raw.beats : [],
      bpm: typeof raw.bpm === 'number' && raw.bpm >= 20 ? raw.bpm : null,
      offset: Math.max(0, raw.offset ?? 0),
      strength: clamp(raw.strength ?? 26, 0, 180),
      angleDeg: raw.angleDeg ?? 0,
      decay: clamp(raw.decay ?? 0.22, 0.04, 3),
      zoomPunch: clamp(raw.zoomPunch ?? 0.035, 0, 0.35),
      onSceneStart: raw.onSceneStart ?? true,
    };
  }

  private computeCinemaCamera(t: number, cfg: ResolvedCinema3D): CinemaCameraState {
    if (!cfg.enabled || (cfg.intensity <= 0.001 && cfg.parallaxDepth <= 0.001)) {
      return {
        active: false,
        intensity: 0,
        parallaxDepth: 0,
        chromaticPx: 0,
        swayX: 0,
        swayY: 0,
        rollRad: 0,
        skewX: 0,
        skewY: 0,
        zoom: 1,
      };
    }

    const scale = this.getScale();
    const I = cfg.intensity;
    const P = cfg.parallaxDepth;
    const [p0, p1, p2] = this.camPhases;

    // Multi-harmonic organic Lissajous gimbal drift (non-repeating natural handheld feel)
    const waveX =
      Math.sin(t * 0.62 + p0) * 0.58 +
      Math.sin(t * 1.19 + p1) * 0.28 +
      Math.cos(t * 1.91 + p2) * 0.14;
    const waveY =
      Math.cos(t * 0.54 + p1) * 0.6 +
      Math.sin(t * 1.07 + p2) * 0.26 +
      Math.sin(t * 1.73 + p0) * 0.14;
    const waveRoll =
      Math.sin(t * 0.47 + p2) * 0.68 + Math.cos(t * 0.94 + p0) * 0.32;

    const swayX = waveX * 19 * I * scale;
    const swayY = waveY * 13 * I * scale;
    const rollRad = waveRoll * 0.0185 * I;
    const skewX = Math.sin(t * 0.71 + p1) * 0.0135 * I;
    const skewY = Math.cos(t * 0.58 + p0) * 0.0085 * I;
    // Gentle overscan zoom keeps corners covered during camera roll/parallax sway
    const zoom = 1 + (0.022 + 0.012 * Math.sin(t * 0.44 + p0)) * Math.max(I, P * 0.65);
    const chromaticPx =
      cfg.chromaticAberration * (0.75 + 0.45 * Math.abs(waveX)) * 1.35 * scale;

    return {
      active: true,
      intensity: I,
      parallaxDepth: P,
      chromaticPx,
      swayX,
      swayY,
      rollRad,
      skewX,
      skewY,
      zoom,
    };
  }

  /**
   * Applies multi-plane 3D camera perspective & parallax transform to the current Canvas layer.
   * Far layers use smaller depth (0.35), hero lyrics use mid-near (1.25), foreground lens dust uses (1.85).
   */
  private withCinemaPlane(
    ctx: CanvasRenderingContext2D,
    cam: CinemaCameraState,
    depthFactor: number,
    draw: () => void
  ): void {
    if (!cam.active) {
      draw();
      return;
    }

    const { width: W, height: H } = this;
    const pMult = 0.25 + 0.75 * cam.parallaxDepth;
    const tx = cam.swayX * depthFactor * pMult;
    const ty = cam.swayY * depthFactor * pMult;
    const rot = cam.rollRad * (0.45 + 0.55 * depthFactor);
    const skX = cam.skewX * depthFactor;
    const skY = cam.skewY * depthFactor;
    const z = 1 + (cam.zoom - 1) * (0.65 + 0.35 * depthFactor);

    ctx.save();
    ctx.translate(W / 2 + tx, H / 2 + ty);
    ctx.rotate(rot);
    ctx.transform(1, skY, skX, 1, 0, 0);
    ctx.scale(z, z);
    ctx.translate(-W / 2, -H / 2);
    draw();
    ctx.restore();
  }

  private getScale(): number {
    const designW = this.script.meta.width || 1024;
    const designH = this.script.meta.height || 576;
    return Math.min(this.width / designW, this.height / designH);
  }

  private resolveX(x: number, zone?: OverlayScene['zone']): number {
    const designW = this.script.meta.width || 1024;
    let px = Math.abs(x) <= 1.5 ? x * this.width : (x / designW) * this.width;
    if (zone === 'left' && Math.abs(x - 0.5) < 0.001) {
      px = this.width * 0.28;
    } else if (zone === 'right' && Math.abs(x - 0.5) < 0.001) {
      px = this.width * 0.72;
    }
    return px;
  }

  private resolveY(y: number): number {
    const designH = this.script.meta.height || 576;
    return Math.abs(y) <= 1.5 ? y * this.height : (y / designH) * this.height;
  }

  public renderFrame(frameIndex: number): void {
    const fps = Math.max(1, this.script.meta.fps || 30);
    const t = Math.max(0, frameIndex) / fps;
    this.renderAtTime(t);
  }

  public renderAtTime(timeSec: number): void {
    const t = clamp(timeSec, 0, Math.max(0.01, this.script.meta.duration + 0.5));
    const mode = this.script.meta.mode;
    const cinemaCfg = this.resolveCinema3D();
    const cam = this.computeCinemaCamera(t, cinemaCfg);
    const waveCfg = this.resolveFilmScanWave();
    const beatCfg = this.resolveBeatBlur();
    const isTransparent =
      Boolean(this.options.transparentComposite) ||
      this.script.meta.background.type === 'transparent';

    if (mode === 'spotify') {
      this.renderSpotifyMode(t, cinemaCfg, cam);
    } else if (mode === 'aesthetic') {
      this.renderAestheticMode(t, cinemaCfg, cam);
    } else {
      this.renderOverlayMode(t, cinemaCfg, cam);
    }

    // Draw bottom-left 4-point cornerStar BEFORE scanline wave so the star warps together with the frame
    if (waveCfg.enabled && waveCfg.cornerStar) {
      this.drawBottomLeftCornerStar(this.ctx, t, 0.96);
    }

    // Post-FX 1: Beat Directional Blur (syncs to beats[], bpm, or scene transitions)
    if (beatCfg.enabled) {
      this.applyBeatDirectionalBlur(t, beatCfg, isTransparent);
    }

    // Post-FX 2: Rolling Scanline Wave (narrow sweeping horizontal spike bands)
    if (waveCfg.enabled && waveCfg.amplitudeX > 0.1) {
      this.applyFilmScanWave(t, waveCfg, isTransparent);
    }
  }

  // =========================================================================
  // MODE 1: OVERLAY (#000000 Pure Black for Screen / Lighten Blend)
  // =========================================================================
  private renderOverlayMode(
    t: number,
    cinemaCfg: ResolvedCinema3D,
    cam: CinemaCameraState
  ): void {
    const { ctx, width: W, height: H } = this;
    const bg = this.script.meta.background;
    const isTransparent = this.options.transparentComposite || bg.type === 'transparent';

    ctx.save();
    ctx.clearRect(0, 0, W, H);
    if (!isTransparent) {
      ctx.fillStyle = '#000000';
      ctx.fillRect(0, 0, W, H);
    }

    // Far plane: Upward drifting white star/dust field (with 3D depth parallax if cinema3d enabled)
    this.withCinemaPlane(ctx, cam, 0.55, () => {
      this.drawStarField(ctx, t, 1.0, cam);
    });

    if (bg.glassFrame) {
      this.withCinemaPlane(ctx, cam, 0.88, () => {
        this.drawRoundedGlassFrame(ctx, t, 0.92);
      });
    }

    if (bg.sparkles) {
      this.withCinemaPlane(ctx, cam, 1.65, () => {
        this.drawSparkleDiamonds(ctx, t, 0.88, false);
      });
    }

    if (bg.raindrops) {
      this.withCinemaPlane(ctx, cam, 1.78, () => {
        this.drawRaindropsOnGlass(ctx, t, 0.72);
      });
    }

    // Hero lyric plane (mid-near parallax)
    this.withCinemaPlane(ctx, cam, 1.22, () => {
      this.renderActiveScenes(ctx, t, 1.0, cam);
    });

    if (!isTransparent && bg.vignette) {
      this.drawVignette(ctx, 0.45);
    }

    if (cinemaCfg.enabled && cinemaCfg.filmGrain > 0.01) {
      this.drawFilmGrain(ctx, t, cinemaCfg.filmGrain * 0.7, isTransparent);
    }
    ctx.restore();
  }

  // =========================================================================
  // MODE 2: AESTHETIC (2-Phase Rap Kinetic + POV Rounded Glass Frame + 3D Wave)
  // =========================================================================
  private renderAestheticMode(
    t: number,
    cinemaCfg: ResolvedCinema3D,
    cam: CinemaCameraState
  ): void {
    const { ctx, width: W, height: H } = this;
    const bg = this.script.meta.background;
    const isTransparent = this.options.transparentComposite || bg.type === 'transparent';

    ctx.save();
    ctx.clearRect(0, 0, W, H);

    // Plane 0 (Far): Backdrop / external video + twilight bokeh
    if (!isTransparent) {
      this.withCinemaPlane(ctx, cam, 0.36, () => {
        if (this.options.externalBgSource) {
          this.drawCoverMedia(ctx, this.options.externalBgSource);
          ctx.fillStyle = 'rgba(6, 8, 16, 0.42)';
          ctx.fillRect(0, 0, W, H);
        } else if (bg.type === 'black') {
          ctx.fillStyle = '#000000';
          ctx.fillRect(0, 0, W, H);
        } else {
          this.drawMoodyTwilightBackdrop(ctx, t);
        }
      });

      if (bg.vignette !== false) {
        this.drawVignette(ctx, 0.58);
      }
    }

    // Subtle 3D anamorphic light-wave ribbons sweeping behind glass
    if (cinemaCfg.enabled && cinemaCfg.intensity > 0.05) {
      this.withCinemaPlane(ctx, cam, 0.62, () => {
        this.drawCinemaAnamorphicWaves(ctx, t, cinemaCfg.intensity, isTransparent ? 0.55 : 0.9);
      });
    }

    // Light leak (warm crimson/amber glow at corners)
    if (bg.lightLeak !== false) {
      this.withCinemaPlane(ctx, cam, 0.72, () => {
        this.drawLightLeaks(ctx, t, isTransparent ? 0.65 : 0.88);
      });
    }

    // Floating dust stars
    this.withCinemaPlane(ctx, cam, 0.58, () => {
      this.drawStarField(ctx, t, 0.78, cam);
    });

    // Plane 1 (Mid): Rounded Glass Frame
    const activeScenes = this.getScenesAtTime(t);
    let glassWeight = bg.glassFrame ? 1 : 0;
    if (activeScenes.length > 0) {
      const explicitScene = activeScenes.find((s) => s.scene.glassFrame !== undefined);
      if (explicitScene) {
        glassWeight = explicitScene.scene.glassFrame ? explicitScene.sceneWeight : 0;
      }
    }
    if (glassWeight > 0.01) {
      this.withCinemaPlane(ctx, cam, 0.92, () => {
        this.drawRoundedGlassFrame(ctx, t, glassWeight);
      });
    }

    // Plane 2 (Hero): Kinetic / dual-layer / word-by-word / letter-shatter lyrics
    this.withCinemaPlane(ctx, cam, 1.3, () => {
      this.renderActiveScenes(ctx, t, 1.0, cam);
    });

    // Plane 3 (Near Foreground): Sparkle Diamonds + Bottom-left color-shifting star + Raindrops
    const scanWave = this.resolveFilmScanWave();
    const skipInternalCornerStar = scanWave.enabled && scanWave.cornerStar;
    if (bg.sparkles !== false) {
      this.withCinemaPlane(ctx, cam, 1.72, () => {
        this.drawSparkleDiamonds(
          ctx,
          t,
          1.0,
          !skipInternalCornerStar && bg.bottomLeftStar !== false && glassWeight > 0.15
        );
      });
    }

    if (bg.raindrops) {
      this.withCinemaPlane(ctx, cam, 1.85, () => {
        this.drawRaindropsOnGlass(ctx, t, 0.85);
      });
    }

    // Scene transition flash / whip-blur overlay accent
    for (const { scene } of activeScenes) {
      if (scene.transitionIn === 'whip-blur' || scene.transitionIn === 'flash') {
        const dt = t - scene.start;
        if (dt >= 0 && dt < 0.34) {
          const p = 1 - easeOutCubic(dt / 0.34);
          this.drawTransitionWhipFlash(ctx, p, scene.transitionIn === 'whip-blur');
        }
      }
    }

    // 35mm Deterministic Film Grain pass
    if (cinemaCfg.enabled && cinemaCfg.filmGrain > 0.01) {
      this.drawFilmGrain(ctx, t, cinemaCfg.filmGrain, isTransparent);
    }

    ctx.restore();
  }

  // =========================================================================
  // MODE 3: SPOTIFY (Procedural Dark Spotify UI + Blur + Raindrops + 3D Wave)
  // =========================================================================
  private renderSpotifyMode(
    t: number,
    cinemaCfg: ResolvedCinema3D,
    cam: CinemaCameraState
  ): void {
    const { ctx, spotifyCtx, spotifyCanvas, width: W, height: H } = this;
    const sp = this.script.meta.spotify;
    const bg = this.script.meta.background;
    const scale = this.getScale();
    const duration = this.script.meta.duration;

    const playlist: SpotifyTrack[] =
      sp && sp.playlist.length > 0
        ? sp.playlist
        : [{ title: this.script.meta.title, artist: 'Kinetic Studio', coverColor: '#1DB954' }];
    const activeIndex = clamp(sp?.activeIndex ?? 0, 0, playlist.length - 1);
    const activeTrack = playlist[activeIndex];
    const scrollDur = Math.max(0.4, sp?.scrollDuration ?? 3.0);

    const blurIn = smoothstep(scrollDur - 0.08, scrollDur + 0.55, t);
    const outroStart = sp?.unblurOutro ? Math.max(scrollDur + 1.0, duration - 1.65) : Infinity;
    const blurOut = sp?.unblurOutro ? 1 - smoothstep(outroStart, duration - 0.2, t) : 1;
    const blurFactor = clamp(blurIn * blurOut, 0, 1);

    // 1. Render crisp dark-mode Spotify playlist UI to offscreen spotifyCanvas
    this.drawSpotifyPlaylistUI(spotifyCtx, t, playlist, activeIndex, scrollDur);

    // 2. Plane 0 (Far): Composite Spotify UI onto main stage with animated Gaussian Blur
    ctx.save();
    ctx.clearRect(0, 0, W, H);

    // Ramp 3D camera sway smoothly after playlist selection so intro scroll stays crisp & legible
    const activeCam: CinemaCameraState =
      cam.active && blurFactor > 0.02
        ? {
            ...cam,
            swayX: cam.swayX * blurFactor,
            swayY: cam.swayY * blurFactor,
            rollRad: cam.rollRad * blurFactor,
            skewX: cam.skewX * blurFactor,
            skewY: cam.skewY * blurFactor,
            zoom: lerp(1, cam.zoom, blurFactor),
            chromaticPx: cam.chromaticPx * blurFactor,
          }
        : { ...cam, active: false };

    this.withCinemaPlane(ctx, activeCam, 0.38, () => {
      if (blurFactor > 0.015) {
        const blurPx = blurFactor * 14.5 * scale;
        const pad = Math.ceil(blurPx * 1.8);
        ctx.save();
        ctx.filter = `blur(${blurPx.toFixed(2)}px)`;
        ctx.drawImage(spotifyCanvas, -pad, -pad, W + pad * 2, H + pad * 2);
        ctx.restore();

        const glassGrad = ctx.createLinearGradient(0, 0, 0, H);
        glassGrad.addColorStop(0, `rgba(6, 10, 16, ${(0.52 * blurFactor).toFixed(3)})`);
        glassGrad.addColorStop(0.5, `rgba(8, 12, 20, ${(0.46 * blurFactor).toFixed(3)})`);
        glassGrad.addColorStop(1, `rgba(5, 8, 14, ${(0.62 * blurFactor).toFixed(3)})`);
        ctx.fillStyle = glassGrad;
        ctx.fillRect(0, 0, W, H);
      } else {
        ctx.drawImage(spotifyCanvas, 0, 0, W, H);
      }
    });

    if (cinemaCfg.enabled && cinemaCfg.intensity > 0.05 && blurFactor > 0.05) {
      this.withCinemaPlane(ctx, activeCam, 0.65, () => {
        this.drawCinemaAnamorphicWaves(ctx, t, cinemaCfg.intensity, 0.55 * blurFactor);
      });
    }

    if (bg.glassFrame && blurFactor > 0.05) {
      this.withCinemaPlane(ctx, activeCam, 0.88, () => {
        this.drawRoundedGlassFrame(ctx, t, 0.72 * blurFactor);
      });
    }

    // 3. Prominent Now-Playing Bar
    const barAppear = smoothstep(scrollDur * 0.58, scrollDur * 0.9, t);
    if (barAppear > 0.01) {
      this.withCinemaPlane(ctx, activeCam, 0.95, () => {
        this.drawSpotifyNowPlayingBar(ctx, t, activeTrack, barAppear, blurFactor);
      });
    }

    // Subtle floating dust particles during lyric section
    if (bg.starCount > 0 && blurFactor > 0.05) {
      this.withCinemaPlane(ctx, activeCam, 0.65, () => {
        this.drawStarField(ctx, t, 0.45 * blurFactor, activeCam);
      });
    }

    // 4. Plane 2 (Hero): Fixed Song Header & 2-Line Word-by-Word Glowing Lyrics
    if (blurFactor > 0.03) {
      this.withCinemaPlane(ctx, activeCam, 1.28, () => {
        this.drawSpotifyCenterHeader(ctx, t, activeTrack, blurFactor);
        this.renderActiveScenes(ctx, t, blurFactor, activeCam);
      });
    }

    // 5. Plane 3 (Near Lens): Raindrops & Sparkles on Frosted Glass
    if (bg.sparkles && blurFactor > 0.05) {
      this.withCinemaPlane(ctx, activeCam, 1.7, () => {
        this.drawSparkleDiamonds(ctx, t, 0.75 * blurFactor, false);
      });
    }

    if (bg.raindrops !== false && blurFactor > 0.02) {
      this.withCinemaPlane(ctx, activeCam, 1.82, () => {
        this.drawRaindropsOnGlass(ctx, t, blurFactor);
      });
    }

    // 6. Optional Diagonal-Slash light beam transition right at scrollDuration
    if (sp?.slashTransition !== false) {
      const slashStart = scrollDur - 0.22;
      const slashDur = 0.56;
      if (t >= slashStart && t <= slashStart + slashDur) {
        const slashProgress = (t - slashStart) / slashDur;
        this.drawDiagonalSlash(ctx, slashProgress);
      }
    }

    if (bg.vignette !== false) {
      this.drawVignette(ctx, 0.36);
    }

    if (cinemaCfg.enabled && cinemaCfg.filmGrain > 0.01 && blurFactor > 0.02) {
      this.drawFilmGrain(ctx, t, cinemaCfg.filmGrain * blurFactor, false);
    }

    ctx.restore();
  }

  // =========================================================================
  // CINEMA 3D FILM WAVE & ANALOG GRAIN LAYERS
  // =========================================================================
  private drawCinemaAnamorphicWaves(
    ctx: CanvasRenderingContext2D,
    t: number,
    intensity: number,
    opacityScale: number
  ): void {
    const { width: W, height: H } = this;
    const scale = this.getScale();
    const alpha = clamp(0.075 * intensity * opacityScale, 0, 0.22);
    if (alpha <= 0.004) return;

    ctx.save();
    for (let waveIdx = 0; waveIdx < 2; waveIdx++) {
      const baseY = H * (waveIdx === 0 ? 0.34 : 0.68);
      const amp = (28 + waveIdx * 16) * intensity * scale;
      const freq = waveIdx === 0 ? 0.0042 : 0.0056;
      const speed = waveIdx === 0 ? 0.95 : -0.78;
      const bandH = (84 + waveIdx * 24) * scale;

      ctx.beginPath();
      const step = Math.max(16, Math.round(W / 32));
      for (let x = -step; x <= W + step; x += step) {
        const y =
          baseY +
          Math.sin(x * freq + t * speed + waveIdx * 2.1) * amp +
          Math.cos(x * freq * 1.8 - t * speed * 0.7) * (amp * 0.35);
        if (x === -step) ctx.moveTo(x, y - bandH / 2);
        else ctx.lineTo(x, y - bandH / 2);
      }
      for (let x = W + step; x >= -step; x -= step) {
        const y =
          baseY +
          Math.sin(x * freq + t * speed + waveIdx * 2.1) * amp +
          Math.cos(x * freq * 1.8 - t * speed * 0.7) * (amp * 0.35);
        ctx.lineTo(x, y + bandH / 2);
      }
      ctx.closePath();

      const grad = ctx.createLinearGradient(0, baseY - bandH, 0, baseY + bandH);
      const rgb = waveIdx === 0 ? '96, 195, 255' : '255, 130, 165';
      grad.addColorStop(0, `rgba(${rgb}, 0)`);
      grad.addColorStop(0.5, `rgba(${rgb}, ${alpha.toFixed(3)})`);
      grad.addColorStop(1, `rgba(${rgb}, 0)`);
      ctx.fillStyle = grad;
      ctx.fill();
    }
    ctx.restore();
  }

  private drawFilmGrain(
    ctx: CanvasRenderingContext2D,
    t: number,
    grainAmount: number,
    isTransparent: boolean
  ): void {
    if (this.grainTiles.length === 0 || grainAmount <= 0.005) return;
    const { width: W, height: H } = this;
    // Classic 24fps analog cinema grain cadence (100% deterministic per frame t)
    const grainFrame = Math.floor(t * 24);
    const tile = this.grainTiles[Math.abs(grainFrame) % this.grainTiles.length];
    const pattern = ctx.createPattern(tile, 'repeat');
    if (!pattern) return;

    const shiftRand = createSeededRandom((this.script.meta.background.seed || 2026) + grainFrame * 131);
    const ox = Math.floor(shiftRand() * 128);
    const oy = Math.floor(shiftRand() * 128);

    ctx.save();
    ctx.globalAlpha = clamp(grainAmount * 0.24, 0, 0.35);
    ctx.globalCompositeOperation = isTransparent ? 'source-atop' : 'overlay';
    ctx.translate(-ox, -oy);
    ctx.fillStyle = pattern;
    ctx.fillRect(ox, oy, W + 128, H + 128);
    ctx.restore();
  }

  // =========================================================================
  // ROLLING SCANLINE WAVE (filmScanWave) & BEAT DIRECTIONAL BLUR (beatBlur)
  // =========================================================================
  private drawBottomLeftCornerStar(
    ctx: CanvasRenderingContext2D,
    t: number,
    opacityScale: number
  ): void {
    const { width: W, height: H } = this;
    const scale = this.getScale();
    const cycle = (t * 0.65) % CORNER_STAR_PALETTE.length;
    const idx0 = Math.floor(cycle);
    const idx1 = (idx0 + 1) % CORNER_STAR_PALETTE.length;
    const frac = cycle - idx0;
    const c0 = CORNER_STAR_PALETTE[idx0];
    const c1 = CORNER_STAR_PALETTE[idx1];

    const bx = W * 0.095;
    const by = H * 0.875;
    const beatScale = 1 + 0.12 * Math.sin(t * 4.2);

    this.drawFourPointStar(
      ctx,
      bx,
      by,
      14 * scale * beatScale,
      0.19,
      Math.sin(t * 0.9) * 0.18,
      c0.fill,
      c0.glow,
      (1 - frac) * opacityScale
    );
    this.drawFourPointStar(
      ctx,
      bx,
      by,
      14 * scale * beatScale,
      0.19,
      Math.sin(t * 0.9) * 0.18,
      c1.fill,
      c1.glow,
      frac * opacityScale
    );
    this.drawFourPointStar(
      ctx,
      bx + 16 * scale,
      by - 11 * scale,
      6.8 * scale * (1 + 0.15 * Math.cos(t * 5.1)),
      0.18,
      -0.2,
      '#FFFFFF',
      c1.glow,
      0.86 * opacityScale
    );
  }

  private computeBeatBlurPulse(t: number, cfg: ResolvedBeatBlur): number {
    let bestPulse = 0;
    const decay = cfg.decay;

    const evalTrigger = (triggerT: number) => {
      const dt = t - triggerT;
      if (dt >= 0 && dt < decay) {
        const p = Math.pow(1 - dt / decay, 2.15);
        if (p > bestPulse) bestPulse = p;
      }
    };

    // 1. Explicit beat timestamps (e.g. from Tap-to-Sync)
    for (let i = 0; i < cfg.beats.length; i++) {
      evalTrigger(cfg.beats[i]);
    }

    // 2. Constant BPM grid
    if (cfg.bpm && t >= cfg.offset) {
      const period = 60 / cfg.bpm;
      const beatIdx = Math.floor((t - cfg.offset) / period);
      evalTrigger(cfg.offset + beatIdx * period);
    }

    // 3. Automatic beat directional punch on every scene cut
    if (cfg.onSceneStart) {
      for (let i = 0; i < this.script.scenes.length; i++) {
        const scStart = this.script.scenes[i].start;
        if (scStart > 0.05) {
          evalTrigger(scStart);
        }
      }
    }

    return clamp(bestPulse, 0, 1);
  }

  private applyBeatDirectionalBlur(
    t: number,
    cfg: ResolvedBeatBlur,
    isTransparent: boolean
  ): void {
    const pulse = this.computeBeatBlurPulse(t, cfg);
    if (pulse <= 0.015 || cfg.strength <= 0.1) return;

    const { ctx, fxCtx, fxCanvas, canvas, width: W, height: H } = this;
    const hScale = H / 576;
    const maxDist = cfg.strength * hScale * pulse;
    const rad = (cfg.angleDeg * Math.PI) / 180;
    const ux = Math.cos(rad);
    const uy = Math.sin(rad);
    const zoom = 1 + cfg.zoomPunch * pulse;

    // Copy current rendered frame to scratch buffer
    fxCtx.save();
    fxCtx.clearRect(0, 0, W, H);
    fxCtx.drawImage(canvas, 0, 0);
    fxCtx.restore();

    ctx.save();
    ctx.clearRect(0, 0, W, H);
    if (!isTransparent && this.script.meta.mode === 'overlay') {
      ctx.fillStyle = '#000000';
      ctx.fillRect(0, 0, W, H);
    }

    // 7 symmetrical Gaussian-weighted directional motion-blur taps
    const offsets = [-1, -0.66, -0.33, 0, 0.33, 0.66, 1];
    const weights = [0.09, 0.14, 0.2, 0.34, 0.2, 0.14, 0.09];

    // If opaque non-black backdrop, draw slight overscaled base first so edges never show dark gaps
    if (!isTransparent && this.script.meta.mode !== 'overlay') {
      ctx.save();
      const baseZ = zoom + 0.02 * pulse;
      ctx.translate(W / 2, H / 2);
      ctx.scale(baseZ, baseZ);
      ctx.drawImage(fxCanvas, -W / 2, -H / 2);
      ctx.restore();
    }

    for (let i = 0; i < offsets.length; i++) {
      const shiftX = offsets[i] * maxDist * ux;
      const shiftY = offsets[i] * maxDist * uy;
      ctx.save();
      ctx.globalAlpha = weights[i];
      ctx.translate(W / 2 + shiftX, H / 2 + shiftY);
      ctx.scale(zoom, zoom);
      ctx.drawImage(fxCanvas, -W / 2, -H / 2);
      ctx.restore();
    }

    // Peak beat micro-flash sheen
    if (pulse > 0.35 && !isTransparent) {
      ctx.fillStyle = `rgba(255, 255, 255, ${(0.07 * (pulse - 0.35)).toFixed(3)})`;
      ctx.fillRect(0, 0, W, H);
    }

    ctx.restore();
  }

  private applyFilmScanWave(
    t: number,
    cfg: ResolvedFilmScanWave,
    isTransparent: boolean
  ): void {
    const { ctx, fxCtx, fxCanvas, canvas, width: W, height: H } = this;
    const hScale = H / 576;
    const bandH = Math.max(4, cfg.bandHeight * hScale);
    const halfH = bandH / 2;
    const speedYPx = cfg.speedY * hScale;
    const ampX = cfg.amplitudeX * hScale;
    const rowStep = Math.max(1, Math.round(hScale));
    const bandCount = cfg.bandCount;

    // Copy current rendered frame to scratch buffer once
    fxCtx.save();
    fxCtx.clearRect(0, 0, W, H);
    fxCtx.drawImage(canvas, 0, 0);
    fxCtx.restore();

    const isPureBlackOverlay = !isTransparent && this.script.meta.mode === 'overlay';

    ctx.save();
    for (let b = 0; b < bandCount; b++) {
      // Evenly spaced parallel rolling bands sweeping top -> bottom (exact H / bandCount spacing)
      const bandCenterY =
        (((t * speedYPx + (b * H) / bandCount) % H) + H) % H;

      for (let relY = -halfH; relY <= halfH; relY += rowStep) {
        const y = ((Math.round(bandCenterY + relY) % H) + H) % H;
        const sh = Math.min(rowStep, H - y);
        if (sh <= 0) continue;

        const u = clamp(relY / Math.max(1, halfH), -1, 1);
        const env = Math.pow(Math.max(0, Math.cos(u * Math.PI * 0.5)), 1.22);
        if (env <= 0.01) continue;

        const yNorm = y / hScale;
        const primary = Math.sin(yNorm * cfg.frequency + t * cfg.phaseSpeed + b * 2.35);
        const harmonic = Math.sin(
          yNorm * cfg.frequency * 2.18 - t * cfg.phaseSpeed * 1.38 + b * 1.25
        );
        const rawWave = primary * 0.72 + harmonic * 0.28;
        const spike = Math.sign(rawWave) * Math.pow(Math.abs(rawWave), 0.76);
        const dx = spike * ampX * env;

        if (Math.abs(dx) < 0.35) continue;

        // Clear original unwarped row first so no ghost duplicate remains underneath
        ctx.clearRect(0, y, W, sh);
        if (isPureBlackOverlay) {
          ctx.fillStyle = '#000000';
          ctx.fillRect(0, y, W, sh);
        } else if (!isTransparent) {
          // Edge-clamp stretch to prevent dark tear when shifting opaque backgrounds horizontally
          if (dx > 0) {
            ctx.drawImage(fxCanvas, 0, y, 2, sh, 0, y, Math.ceil(dx) + 1, sh);
          } else {
            ctx.drawImage(fxCanvas, W - 2, y, 2, sh, W + Math.floor(dx) - 1, y, Math.ceil(-dx) + 2, sh);
          }
        }

        // Draw horizontally displaced serrated scanline slice
        ctx.drawImage(fxCanvas, 0, y, W, sh, dx, y, W, sh);

        // Subtle analog CRT luminance shimmer on strong horizontal spikes
        const spikeIntensity = Math.abs(dx) / Math.max(1, ampX);
        if (spikeIntensity > 0.32 && !isTransparent) {
          ctx.fillStyle = `rgba(255, 255, 255, ${(0.075 * spikeIntensity * env).toFixed(3)})`;
          ctx.fillRect(0, y, W, sh);
        }
      }
    }
    ctx.restore();
  }
  private drawStarField(
    ctx: CanvasRenderingContext2D,
    t: number,
    opacityScale: number,
    cam: CinemaCameraState
  ): void {
    if (this.stars.length === 0 || opacityScale <= 0.005) return;
    const { width: W, height: H } = this;
    const heightRatio = H / 576;
    const baseVy = this.script.meta.background.starSpeedY * heightRatio;

    ctx.save();
    for (let i = 0; i < this.stars.length; i++) {
      const s = this.stars[i];
      const vy = baseVy * s.speedMult;
      const vx = s.driftX * heightRatio;
      const pShiftX = cam.active ? cam.swayX * (s.depth - 0.8) * 0.55 * cam.parallaxDepth : 0;
      const pShiftY = cam.active ? cam.swayY * (s.depth - 0.8) * 0.55 * cam.parallaxDepth : 0;
      const x = (((s.x0 * W + vx * t + pShiftX) % W) + W) % W;
      const y = (((s.y0 * H + vy * t + pShiftY) % H) + H) % H;
      const twinkle = 0.62 + 0.38 * Math.sin(t * s.twinkleFreq + s.twinklePhase);
      const alpha = clamp(s.baseAlpha * twinkle * opacityScale, 0, 1);
      const r = s.radius * Math.max(0.75, heightRatio);

      if (r > 1.65) {
        const grad = ctx.createRadialGradient(x, y, 0, x, y, r * 2.6);
        grad.addColorStop(0, `rgba(255, 255, 255, ${alpha.toFixed(3)})`);
        grad.addColorStop(0.45, `rgba(235, 245, 255, ${(alpha * 0.42).toFixed(3)})`);
        grad.addColorStop(1, 'rgba(255, 255, 255, 0)');
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(x, y, r * 2.6, 0, Math.PI * 2);
        ctx.fill();
      } else {
        ctx.fillStyle = `rgba(255, 255, 255, ${alpha.toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.restore();
  }

  private drawFourPointStar(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    outerR: number,
    innerRatio: number,
    rotationRad: number,
    fillColor: string,
    glowColor: string,
    alpha: number
  ): void {
    if (alpha <= 0.01 || outerR <= 0.5) return;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(rotationRad);
    ctx.globalAlpha = clamp(alpha, 0, 1);

    const halo = ctx.createRadialGradient(0, 0, 0, 0, 0, outerR * 1.6);
    halo.addColorStop(0, hexToRgba(glowColor, 0.55));
    halo.addColorStop(0.5, hexToRgba(glowColor, 0.18));
    halo.addColorStop(1, hexToRgba(glowColor, 0));
    ctx.fillStyle = halo;
    ctx.beginPath();
    ctx.arc(0, 0, outerR * 1.6, 0, Math.PI * 2);
    ctx.fill();

    const c = outerR * innerRatio;
    ctx.beginPath();
    ctx.moveTo(0, -outerR);
    ctx.quadraticCurveTo(c, -c, outerR, 0);
    ctx.quadraticCurveTo(c, c, 0, outerR);
    ctx.quadraticCurveTo(-c, c, -outerR, 0);
    ctx.quadraticCurveTo(-c, -c, 0, -outerR);
    ctx.closePath();

    ctx.shadowColor = glowColor;
    ctx.shadowBlur = outerR * 0.9;
    ctx.fillStyle = fillColor;
    ctx.fill();
    ctx.restore();
  }

  private drawSparkleDiamonds(
    ctx: CanvasRenderingContext2D,
    t: number,
    opacityScale: number,
    showBottomLeftIcon: boolean
  ): void {
    const { width: W, height: H } = this;
    const scale = this.getScale();

    for (let i = 0; i < this.sparkles.length; i++) {
      const sp = this.sparkles[i];
      const x = (((sp.x0 * W + sp.vx * scale * t) % W) + W) % W;
      const y = (((sp.y0 * H + sp.vy * scale * t) % H) + H) % H;
      const pulse =
        0.35 + 0.65 * Math.pow(0.5 + 0.5 * Math.sin(t * sp.pulseFreq + sp.pulsePhase), 1.7);
      const size = sp.size * scale * (0.7 + 0.45 * pulse);
      const col = SPARKLE_PALETTE[sp.paletteIdx];
      this.drawFourPointStar(
        ctx,
        x,
        y,
        size,
        0.16,
        sp.rotPhase + t * sp.rotSpeed,
        '#FFFFFF',
        col,
        pulse * 0.85 * opacityScale
      );
    }

    if (showBottomLeftIcon) {
      const cycle = (t * 0.65) % CORNER_STAR_PALETTE.length;
      const idx0 = Math.floor(cycle);
      const idx1 = (idx0 + 1) % CORNER_STAR_PALETTE.length;
      const frac = cycle - idx0;
      const c0 = CORNER_STAR_PALETTE[idx0];
      const c1 = CORNER_STAR_PALETTE[idx1];

      const bx = W * 0.132;
      const by = H * 0.832;
      const beatScale = 1 + 0.12 * Math.sin(t * 4.2);

      this.drawFourPointStar(
        ctx,
        bx,
        by,
        13 * scale * beatScale,
        0.19,
        Math.sin(t * 0.9) * 0.18,
        c0.fill,
        c0.glow,
        (1 - frac) * 0.95 * opacityScale
      );
      this.drawFourPointStar(
        ctx,
        bx,
        by,
        13 * scale * beatScale,
        0.19,
        Math.sin(t * 0.9) * 0.18,
        c1.fill,
        c1.glow,
        frac * 0.95 * opacityScale
      );
      this.drawFourPointStar(
        ctx,
        bx + 15 * scale,
        by - 10 * scale,
        6.5 * scale * (1 + 0.15 * Math.cos(t * 5.1)),
        0.18,
        -0.2,
        '#FFFFFF',
        c1.glow,
        0.85 * opacityScale
      );
    }
  }

  private drawMoodyTwilightBackdrop(ctx: CanvasRenderingContext2D, t: number): void {
    const { width: W, height: H } = this;
    const scale = this.getScale();
    const grad = ctx.createLinearGradient(0, 0, W * 0.6, H);
    grad.addColorStop(0, '#0B0F1D');
    grad.addColorStop(0.48, '#131122');
    grad.addColorStop(1, '#1A111B');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, W, H);

    for (let i = 0; i < this.bokehOrbs.length; i++) {
      const b = this.bokehOrbs[i];
      const x = (((b.x0 * W + b.vx * scale * t) % W) + W) % W;
      const y = (((b.y0 * H + b.vy * scale * t) % H) + H) % H;
      const r = b.radius * scale;
      const orb = ctx.createRadialGradient(x, y, 0, x, y, r);
      orb.addColorStop(0, hexToRgba(b.color, b.alpha * 1.25));
      orb.addColorStop(0.55, hexToRgba(b.color, b.alpha * 0.45));
      orb.addColorStop(1, hexToRgba(b.color, 0));
      ctx.fillStyle = orb;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  private drawCoverMedia(
    ctx: CanvasRenderingContext2D,
    media: HTMLVideoElement | HTMLImageElement
  ): void {
    const { width: W, height: H } = this;
    const srcW = media instanceof HTMLVideoElement ? media.videoWidth : media.naturalWidth;
    const srcH = media instanceof HTMLVideoElement ? media.videoHeight : media.naturalHeight;
    if (!srcW || !srcH) return;

    const scale = Math.max(W / srcW, H / srcH);
    const drawW = srcW * scale;
    const drawH = srcH * scale;
    const dx = (W - drawW) / 2;
    const dy = (H - drawH) / 2;
    ctx.drawImage(media, dx, dy, drawW, drawH);
  }

  private drawLightLeaks(
    ctx: CanvasRenderingContext2D,
    t: number,
    strength: number
  ): void {
    const { width: W, height: H } = this;
    const breathe1 = 0.75 + 0.25 * Math.sin(t * 0.85);
    const breathe2 = 0.72 + 0.28 * Math.cos(t * 0.65 + 1.1);

    ctx.save();
    const g1 = ctx.createRadialGradient(
      W * 0.96,
      H * 0.06,
      0,
      W * 0.92,
      H * 0.12,
      Math.max(W, H) * 0.56
    );
    g1.addColorStop(0, `rgba(255, 82, 62, ${(0.24 * breathe1 * strength).toFixed(3)})`);
    g1.addColorStop(0.42, `rgba(255, 138, 68, ${(0.11 * breathe1 * strength).toFixed(3)})`);
    g1.addColorStop(1, 'rgba(255, 82, 62, 0)');
    ctx.fillStyle = g1;
    ctx.fillRect(0, 0, W, H);

    const g2 = ctx.createRadialGradient(
      W * 0.04,
      H * 0.94,
      0,
      W * 0.08,
      H * 0.88,
      Math.max(W, H) * 0.48
    );
    g2.addColorStop(0, `rgba(255, 108, 82, ${(0.18 * breathe2 * strength).toFixed(3)})`);
    g2.addColorStop(0.5, `rgba(210, 62, 98, ${(0.08 * breathe2 * strength).toFixed(3)})`);
    g2.addColorStop(1, 'rgba(210, 62, 98, 0)');
    ctx.fillStyle = g2;
    ctx.fillRect(0, 0, W, H);
    ctx.restore();
  }

  private drawRoundedGlassFrame(
    ctx: CanvasRenderingContext2D,
    t: number,
    weight: number
  ): void {
    const { width: W, height: H } = this;
    const scale = this.getScale();
    const padX = W * 0.085;
    const padY = H * 0.11;
    const fw = W - padX * 2;
    const fh = H - padY * 2;
    const radius = 22 * scale;

    ctx.save();
    ctx.globalAlpha = clamp(weight, 0, 1);

    roundedRectPath(ctx, padX, padY, fw, fh, radius);
    const fillGrad = ctx.createLinearGradient(padX, padY, padX + fw, padY + fh);
    fillGrad.addColorStop(0, 'rgba(255, 255, 255, 0.048)');
    fillGrad.addColorStop(0.5, 'rgba(255, 255, 255, 0.015)');
    fillGrad.addColorStop(1, 'rgba(255, 215, 200, 0.038)');
    ctx.fillStyle = fillGrad;
    ctx.fill();

    const borderGrad = ctx.createLinearGradient(padX, padY, padX + fw, padY + fh);
    const shimmer = 0.5 + 0.5 * Math.sin(t * 1.1);
    borderGrad.addColorStop(0, 'rgba(255, 255, 255, 0.72)');
    borderGrad.addColorStop(0.35 + shimmer * 0.2, 'rgba(255, 255, 255, 0.20)');
    borderGrad.addColorStop(0.75, 'rgba(255, 210, 190, 0.34)');
    borderGrad.addColorStop(1, 'rgba(255, 255, 255, 0.64)');

    ctx.shadowColor = 'rgba(255, 240, 230, 0.52)';
    ctx.shadowBlur = 18 * scale;
    ctx.lineWidth = Math.max(1.15, 1.45 * scale);
    ctx.strokeStyle = borderGrad;
    roundedRectPath(ctx, padX, padY, fw, fh, radius);
    ctx.stroke();

    ctx.shadowBlur = 0;
    ctx.lineWidth = Math.max(0.8, 0.9 * scale);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.28)';
    roundedRectPath(
      ctx,
      padX + 1.5 * scale,
      padY + 1.5 * scale,
      fw - 3 * scale,
      fh - 3 * scale,
      Math.max(2, radius - 1.5 * scale)
    );
    ctx.stroke();

    const pillW = 46 * scale;
    const pillH = 3.2 * scale;
    roundedRectPath(ctx, W / 2 - pillW / 2, padY + 13 * scale, pillW, pillH, pillH / 2);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.32)';
    ctx.fill();

    const eqBaseX = padX + fw - 34 * scale;
    const eqBaseY = padY + fh - 18 * scale;
    for (let b = 0; b < 4; b++) {
      const bh = (4 + 6 * (0.5 + 0.5 * Math.sin(t * 5.2 + b * 1.4))) * scale;
      ctx.fillStyle = 'rgba(255, 255, 255, 0.44)';
      roundedRectPath(ctx, eqBaseX + b * 5 * scale, eqBaseY - bh, 2.4 * scale, bh, 1.2 * scale);
      ctx.fill();
    }

    ctx.restore();
  }

  private drawRaindropsOnGlass(
    ctx: CanvasRenderingContext2D,
    t: number,
    opacityScale: number
  ): void {
    if (opacityScale <= 0.01) return;
    const { width: W, height: H } = this;
    const scale = this.getScale();

    ctx.save();

    for (let i = 0; i < this.rainStreaks.length; i++) {
      const st = this.rainStreaks[i];
      const len = st.length * scale;
      const totalSpan = H + len * 2;
      const headY =
        ((((st.y0 * totalSpan + st.speedY * scale * t) % totalSpan) + totalSpan) % totalSpan) -
        len;
      const baseX = st.x0 * W;
      const wobble = Math.sin(t * st.wobbleFreq + i) * st.wobbleAmp * scale;
      const headX = baseX + wobble;

      const grad = ctx.createLinearGradient(headX, headY - len, headX, headY);
      grad.addColorStop(0, 'rgba(220, 235, 255, 0)');
      grad.addColorStop(
        0.65,
        `rgba(215, 235, 255, ${(st.alpha * 0.55 * opacityScale).toFixed(3)})`
      );
      grad.addColorStop(
        1,
        `rgba(255, 255, 255, ${(st.alpha * 1.25 * opacityScale).toFixed(3)})`
      );

      ctx.strokeStyle = grad;
      ctx.lineWidth = st.width * scale;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(baseX, headY - len);
      ctx.quadraticCurveTo(baseX - wobble * 0.6, headY - len * 0.45, headX, headY);
      ctx.stroke();

      ctx.fillStyle = `rgba(255, 255, 255, ${(st.alpha * 1.6 * opacityScale).toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(headX, headY, st.width * 1.15 * scale, 0, Math.PI * 2);
      ctx.fill();
    }

    for (let i = 0; i < this.rainBeads.length; i++) {
      const d = this.rainBeads[i];
      const x = d.x0 * W;
      const y = (((d.y0 * H + d.driftY * scale * t) % H) + H) % H;
      const rx = d.rx * scale;
      const ry = d.ry * scale;
      const shimmer = 0.85 + 0.15 * Math.sin(t * 1.9 + d.shimmerPhase);
      const a = clamp(d.alpha * shimmer * opacityScale, 0, 1);

      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(d.tilt);

      ctx.fillStyle = `rgba(0, 6, 16, ${(a * 0.34).toFixed(3)})`;
      ctx.beginPath();
      ctx.ellipse(0.5 * scale, 1.2 * scale, rx * 1.02, ry * 1.02, 0, 0, Math.PI * 2);
      ctx.fill();

      const dropGrad = ctx.createLinearGradient(0, -ry, 0, ry);
      dropGrad.addColorStop(0, `rgba(12, 20, 34, ${(a * 0.55).toFixed(3)})`);
      dropGrad.addColorStop(0.52, `rgba(160, 195, 230, ${(a * 0.16).toFixed(3)})`);
      dropGrad.addColorStop(1, `rgba(235, 248, 255, ${(a * 0.68).toFixed(3)})`);
      ctx.fillStyle = dropGrad;
      ctx.beginPath();
      ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = `rgba(255, 255, 255, ${(a * 0.32).toFixed(3)})`;
      ctx.lineWidth = Math.max(0.6, 0.75 * scale);
      ctx.stroke();

      ctx.fillStyle = `rgba(255, 255, 255, ${Math.min(1, a * 1.25).toFixed(3)})`;
      ctx.beginPath();
      ctx.ellipse(
        -rx * 0.32,
        -ry * 0.36,
        Math.max(0.7, rx * 0.26),
        Math.max(0.6, ry * 0.2),
        -0.35,
        0,
        Math.PI * 2
      );
      ctx.fill();

      ctx.restore();
    }

    ctx.restore();
  }

  private drawVignette(ctx: CanvasRenderingContext2D, intensity: number): void {
    const { width: W, height: H } = this;
    const outerR = Math.hypot(W, H) * 0.56;
    const grad = ctx.createRadialGradient(W / 2, H / 2, outerR * 0.42, W / 2, H / 2, outerR);
    grad.addColorStop(0, 'rgba(0, 0, 0, 0)');
    grad.addColorStop(1, `rgba(0, 0, 0, ${clamp(intensity, 0, 0.95).toFixed(3)})`);
    ctx.save();
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, W, H);
    ctx.restore();
  }

  private drawTransitionWhipFlash(
    ctx: CanvasRenderingContext2D,
    strength: number,
    withStreaks: boolean
  ): void {
    const { width: W, height: H } = this;
    ctx.save();
    if (withStreaks) {
      for (let i = 0; i < 7; i++) {
        const y = ((i + 0.5) / 7) * H;
        const h = (10 + (i % 3) * 14) * strength;
        const grad = ctx.createLinearGradient(0, y, W, y);
        grad.addColorStop(0, 'rgba(0, 240, 255, 0)');
        grad.addColorStop(0.5, `rgba(255, 255, 255, ${(0.28 * strength).toFixed(3)})`);
        grad.addColorStop(1, 'rgba(255, 42, 84, 0)');
        ctx.fillStyle = grad;
        ctx.fillRect(0, y - h / 2, W, h);
      }
    }
    ctx.fillStyle = `rgba(255, 255, 255, ${(0.18 * strength).toFixed(3)})`;
    ctx.fillRect(0, 0, W, H);
    ctx.restore();
  }

  // =========================================================================
  // SPOTIFY PROCEDURAL UI COMPONENTS
  // =========================================================================
  private drawSpotifyPlaylistUI(
    sCtx: CanvasRenderingContext2D,
    t: number,
    playlist: SpotifyTrack[],
    activeIndex: number,
    scrollDur: number
  ): void {
    const { width: W, height: H } = this;
    const scale = this.getScale();
    const activeTrack = playlist[activeIndex];
    const headerTint = activeTrack.coverColor || '#1DB954';

    sCtx.save();

    const bgGrad = sCtx.createLinearGradient(0, 0, 0, H);
    bgGrad.addColorStop(0, hexToRgba(headerTint, 1));
    bgGrad.addColorStop(0.34, '#161A1E');
    bgGrad.addColorStop(1, '#0A0B0D');
    sCtx.fillStyle = '#0A0B0D';
    sCtx.fillRect(0, 0, W, H);
    sCtx.globalAlpha = 0.55;
    sCtx.fillStyle = bgGrad;
    sCtx.fillRect(0, 0, W, H);
    sCtx.globalAlpha = 1;

    const containerW = Math.min(W * 0.88, 660 * scale);
    const leftX = (W - containerW) / 2;
    const headerH = 104 * scale;

    const playlistName =
      this.script.meta.spotify?.playlistTitle || 'Đêm Mưa Thành Phố • Sad Vibes';

    const headerCoverSize = 54 * scale;
    const hcx = leftX;
    const hcy = 26 * scale;
    roundedRectPath(sCtx, hcx, hcy, headerCoverSize, headerCoverSize, 8 * scale);
    const hcGrad = sCtx.createLinearGradient(
      hcx,
      hcy,
      hcx + headerCoverSize,
      hcy + headerCoverSize
    );
    hcGrad.addColorStop(0, headerTint);
    hcGrad.addColorStop(1, '#191414');
    sCtx.fillStyle = hcGrad;
    sCtx.fill();

    sCtx.fillStyle = 'rgba(255,255,255,0.88)';
    sCtx.font = `700 ${(22 * scale).toFixed(1)}px ${UI_SANS_FAMILY}`;
    sCtx.textAlign = 'center';
    sCtx.textBaseline = 'middle';
    sCtx.fillText('♪', hcx + headerCoverSize / 2, hcy + headerCoverSize / 2 + 1 * scale);

    sCtx.textAlign = 'left';
    sCtx.textBaseline = 'alphabetic';
    sCtx.fillStyle = 'rgba(255, 255, 255, 0.62)';
    sCtx.font = `600 ${(10.5 * scale).toFixed(1)}px ${UI_SANS_FAMILY}`;
    sCtx.fillText(
      'SPOTIFY PLAYLIST • VIETNAMESE CHILL',
      hcx + headerCoverSize + 14 * scale,
      hcy + 18 * scale
    );

    sCtx.fillStyle = '#FFFFFF';
    sCtx.font = `800 ${(19.5 * scale).toFixed(1)}px ${UI_SANS_FAMILY}`;
    sCtx.fillText(playlistName, hcx + headerCoverSize + 14 * scale, hcy + 42 * scale);

    const fabR = 20 * scale;
    const fabX = leftX + containerW - fabR;
    const fabY = hcy + headerCoverSize / 2;
    sCtx.fillStyle = '#1DB954';
    sCtx.beginPath();
    sCtx.arc(fabX, fabY, fabR, 0, Math.PI * 2);
    sCtx.fill();

    sCtx.fillStyle = '#000000';
    sCtx.beginPath();
    sCtx.moveTo(fabX - 4.5 * scale, fabY - 6.5 * scale);
    sCtx.lineTo(fabX + 7.5 * scale, fabY);
    sCtx.lineTo(fabX - 4.5 * scale, fabY + 6.5 * scale);
    sCtx.closePath();
    sCtx.fill();

    sCtx.fillStyle = 'rgba(255, 255, 255, 0.08)';
    sCtx.fillRect(leftX, headerH - 6 * scale, containerW, 1);

    const rowH = 58 * scale;
    const listTop = headerH + 4 * scale;
    const listVisibleH = H - listTop;
    const scrollPhase = clamp(t / Math.max(0.25, scrollDur * 0.8), 0, 1);
    const easedScroll = easeOutQuart(scrollPhase);
    const selectWeight = smoothstep(scrollDur * 0.68, scrollDur * 0.92, t);

    const totalScrollRows = playlist.length * 2 + activeIndex;
    const targetViewportY = listTop + Math.min(listVisibleH * 0.34, 128 * scale);
    const currentFocusRow = lerp(0, totalScrollRows, easedScroll);

    sCtx.save();
    sCtx.beginPath();
    sCtx.rect(0, listTop - 2 * scale, W, listVisibleH + 4 * scale);
    sCtx.clip();

    const firstVirtualIdx = Math.max(0, Math.floor(currentFocusRow - 4));
    const lastVirtualIdx = Math.ceil(currentFocusRow + 8);

    for (let vIdx = firstVirtualIdx; vIdx <= lastVirtualIdx; vIdx++) {
      const trackIdx = ((vIdx % playlist.length) + playlist.length) % playlist.length;
      const track = playlist[trackIdx];
      const rowY = targetViewportY + (vIdx - currentFocusRow) * rowH;

      if (rowY + rowH < listTop - rowH || rowY > H + rowH) continue;

      const isChosenRow = vIdx === totalScrollRows;
      const activeBlend = isChosenRow ? selectWeight : 0;

      if (activeBlend > 0.01) {
        roundedRectPath(
          sCtx,
          leftX - 8 * scale,
          rowY + 3 * scale,
          containerW + 16 * scale,
          rowH - 6 * scale,
          10 * scale
        );
        sCtx.fillStyle = `rgba(29, 185, 84, ${(0.13 * activeBlend).toFixed(3)})`;
        sCtx.fill();
      }

      const thumbSize = 42 * scale;
      const tx = leftX + 4 * scale;
      const ty = rowY + (rowH - thumbSize) / 2;
      const covColor = track.coverColor || '#3B82F6';
      roundedRectPath(sCtx, tx, ty, thumbSize, thumbSize, 6 * scale);
      const thumbGrad = sCtx.createLinearGradient(tx, ty, tx + thumbSize, ty + thumbSize);
      thumbGrad.addColorStop(0, covColor);
      thumbGrad.addColorStop(1, '#121318');
      sCtx.fillStyle = thumbGrad;
      sCtx.fill();

      sCtx.strokeStyle = 'rgba(255,255,255,0.22)';
      sCtx.lineWidth = Math.max(0.8, 1 * scale);
      sCtx.beginPath();
      sCtx.arc(tx + thumbSize / 2, ty + thumbSize / 2, thumbSize * 0.26, 0, Math.PI * 2);
      sCtx.stroke();

      const textX = tx + thumbSize + 14 * scale;
      sCtx.textAlign = 'left';
      sCtx.textBaseline = 'alphabetic';
      sCtx.font = `700 ${(14.5 * scale).toFixed(1)}px ${UI_SANS_FAMILY}`;
      sCtx.fillStyle = activeBlend > 0.5 ? '#1DB954' : '#F4F4F5';
      sCtx.fillText(track.title, textX, rowY + 24 * scale);

      const badgeW = 20 * scale;
      const badgeH = 11 * scale;
      roundedRectPath(sCtx, textX, rowY + 31 * scale, badgeW, badgeH, 2.5 * scale);
      sCtx.fillStyle = 'rgba(255,255,255,0.18)';
      sCtx.fill();
      sCtx.fillStyle = '#0B0D10';
      sCtx.font = `800 ${(7.2 * scale).toFixed(1)}px ${UI_SANS_FAMILY}`;
      sCtx.textAlign = 'center';
      sCtx.fillText('HQ', textX + badgeW / 2, rowY + 39.2 * scale);

      sCtx.textAlign = 'left';
      sCtx.fillStyle = '#A1A1AA';
      sCtx.font = `500 ${(12 * scale).toFixed(1)}px ${UI_SANS_FAMILY}`;
      sCtx.fillText(track.artist, textX + badgeW + 7 * scale, rowY + 40.5 * scale);

      const rightEdge = leftX + containerW - 8 * scale;
      if (activeBlend > 0.25) {
        this.drawEqualizerBars(
          sCtx,
          rightEdge - 28 * scale,
          rowY + rowH / 2 + 7 * scale,
          scale,
          t,
          activeBlend
        );
      } else {
        sCtx.textAlign = 'right';
        sCtx.fillStyle = 'rgba(255,255,255,0.42)';
        sCtx.font = `500 ${(11.5 * scale).toFixed(1)}px ${UI_SANS_FAMILY}`;
        const durText = track.durationLabel || `3:${24 + ((trackIdx * 11) % 32)}`;
        sCtx.fillText(`${durText}   •••`, rightEdge, rowY + rowH / 2 + 4 * scale);
      }
    }

    sCtx.restore();
    sCtx.restore();
  }

  private drawEqualizerBars(
    ctx: CanvasRenderingContext2D,
    x: number,
    bottomY: number,
    scale: number,
    t: number,
    alpha: number
  ): void {
    ctx.save();
    ctx.globalAlpha = clamp(alpha, 0, 1);
    ctx.fillStyle = '#1DB954';
    const freqs = [7.4, 9.8, 6.2];
    const phases = [0.0, 1.7, 3.1];
    const barW = 3.2 * scale;
    const gap = 2.4 * scale;

    for (let i = 0; i < 3; i++) {
      const wave = 0.25 + 0.75 * (0.5 + 0.5 * Math.sin(t * freqs[i] + phases[i]));
      const h = (4 + 12.5 * wave) * scale;
      roundedRectPath(ctx, x + i * (barW + gap), bottomY - h, barW, h, 1.5 * scale);
      ctx.fill();
    }
    ctx.restore();
  }

  private drawSpotifyNowPlayingBar(
    ctx: CanvasRenderingContext2D,
    t: number,
    track: SpotifyTrack,
    appearWeight: number,
    blurFactor: number
  ): void {
    const { width: W, height: H } = this;
    const scale = this.getScale();
    const barW = Math.min(W * 0.88, 640 * scale);
    const barH = 54 * scale;
    const bx = (W - barW) / 2;
    const slideOffset = (1 - easeOutCubic(appearWeight)) * 28 * scale;
    const by = H - barH - 18 * scale + slideOffset;

    ctx.save();
    ctx.globalAlpha = clamp(appearWeight, 0, 1);

    ctx.shadowColor = 'rgba(0, 0, 0, 0.55)';
    ctx.shadowBlur = 18 * scale;
    roundedRectPath(ctx, bx, by, barW, barH, 11 * scale);
    ctx.fillStyle = blurFactor > 0.3 ? 'rgba(20, 24, 29, 0.88)' : 'rgba(24, 28, 32, 0.96)';
    ctx.fill();

    ctx.shadowBlur = 0;
    ctx.strokeStyle = `rgba(29, 185, 84, ${(0.28 + 0.16 * blurFactor).toFixed(3)})`;
    ctx.lineWidth = Math.max(1, 1.15 * scale);
    ctx.stroke();

    const covS = 38 * scale;
    const cx = bx + 8 * scale;
    const cy = by + (barH - covS) / 2;
    roundedRectPath(ctx, cx, cy, covS, covS, 6 * scale);
    const cg = ctx.createLinearGradient(cx, cy, cx + covS, cy + covS);
    cg.addColorStop(0, track.coverColor || '#1DB954');
    cg.addColorStop(1, '#121212');
    ctx.fillStyle = cg;
    ctx.fill();

    const tx = cx + covS + 12 * scale;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = '#1DB954';
    ctx.font = `700 ${(13.5 * scale).toFixed(1)}px ${UI_SANS_FAMILY}`;
    ctx.fillText(track.title, tx, by + 23 * scale);

    ctx.fillStyle = '#D4D4D8';
    ctx.font = `500 ${(11 * scale).toFixed(1)}px ${UI_SANS_FAMILY}`;
    ctx.fillText(`${track.artist}  •  Đang phát`, tx, by + 39 * scale);

    this.drawEqualizerBars(ctx, bx + barW - 56 * scale, by + barH / 2 + 7 * scale, scale, t, 1.0);

    const px = bx + barW - 24 * scale;
    const py = by + barH / 2;
    ctx.fillStyle = '#FFFFFF';
    roundedRectPath(ctx, px - 5 * scale, py - 6.5 * scale, 3.2 * scale, 13 * scale, 1 * scale);
    ctx.fill();
    roundedRectPath(ctx, px + 1.8 * scale, py - 6.5 * scale, 3.2 * scale, 13 * scale, 1 * scale);
    ctx.fill();

    const progress = clamp(t / Math.max(1, this.script.meta.duration), 0, 1);
    const progMargin = 10 * scale;
    const progW = barW - progMargin * 2;
    const progY = by + barH - 3.2 * scale;
    ctx.fillStyle = 'rgba(255, 255, 255, 0.14)';
    ctx.fillRect(bx + progMargin, progY, progW, 2 * scale);
    ctx.fillStyle = '#1DB954';
    ctx.fillRect(bx + progMargin, progY, progW * progress, 2 * scale);

    ctx.restore();
  }

  private drawSpotifyCenterHeader(
    ctx: CanvasRenderingContext2D,
    t: number,
    track: SpotifyTrack,
    alpha: number
  ): void {
    const { width: W, height: H } = this;
    const scale = this.getScale();
    const cx = W / 2;
    const topY = H * 0.245;

    ctx.save();
    ctx.globalAlpha = clamp(alpha, 0, 1);

    this.drawFourPointStar(
      ctx,
      cx,
      topY - 24 * scale,
      7.5 * scale,
      0.2,
      t * 0.85,
      '#FFFFFF',
      '#A7F3D0',
      alpha * 0.92
    );

    const titleUpper = track.title.toLocaleUpperCase('vi-VN');
    ctx.font = `800 ${(16.5 * scale).toFixed(1)}px ${UI_SANS_FAMILY}`;
    ctx.textBaseline = 'middle';
    ctx.shadowColor = 'rgba(255, 255, 255, 0.45)';
    ctx.shadowBlur = 12 * scale;
    ctx.fillStyle = '#FFFFFF';
    this.fillTrackedText(ctx, titleUpper, cx, topY, 'center', 3.2 * scale);

    const artistUpper = `— ${track.artist.toLocaleUpperCase('vi-VN')} —`;
    ctx.font = `600 ${(11.5 * scale).toFixed(1)}px ${UI_SANS_FAMILY}`;
    ctx.shadowBlur = 6 * scale;
    ctx.fillStyle = 'rgba(228, 232, 240, 0.84)';
    this.fillTrackedText(ctx, artistUpper, cx, topY + 22 * scale, 'center', 2.4 * scale);

    ctx.restore();
  }

  private drawDiagonalSlash(ctx: CanvasRenderingContext2D, progress: number): void {
    const { width: W, height: H } = this;
    const p = clamp(progress, 0, 1);
    const diag = Math.hypot(W, H);
    const sweep = lerp(-diag * 0.55, diag * 0.55, easeOutCubic(p));
    const beamFade = Math.sin(p * Math.PI);

    ctx.save();
    ctx.translate(W / 2, H / 2);
    ctx.rotate(-Math.PI / 5.4);

    const beamH = 74 * this.getScale() * (0.6 + 0.5 * beamFade);
    const grad = ctx.createLinearGradient(0, sweep - beamH, 0, sweep + beamH);
    grad.addColorStop(0, 'rgba(29, 185, 84, 0)');
    grad.addColorStop(0.35, `rgba(125, 249, 255, ${(0.35 * beamFade).toFixed(3)})`);
    grad.addColorStop(0.5, `rgba(255, 255, 255, ${(0.95 * beamFade).toFixed(3)})`);
    grad.addColorStop(0.65, `rgba(29, 185, 84, ${(0.38 * beamFade).toFixed(3)})`);
    grad.addColorStop(1, 'rgba(29, 185, 84, 0)');

    ctx.fillStyle = grad;
    ctx.fillRect(-diag, sweep - beamH, diag * 2, beamH * 2);
    ctx.restore();

    if (beamFade > 0.1) {
      ctx.save();
      ctx.fillStyle = `rgba(235, 255, 250, ${(0.22 * Math.pow(beamFade, 2)).toFixed(3)})`;
      ctx.fillRect(0, 0, W, H);
      ctx.restore();
    }
  }

  // =========================================================================
  // SCENE & TOKEN KINETIC TYPOGRAPHY PIPELINE
  // =========================================================================
  private getScenesAtTime(t: number): { scene: OverlayScene; sceneWeight: number }[] {
    const result: { scene: OverlayScene; sceneWeight: number }[] = [];
    for (const scene of this.script.scenes) {
      const tailPad = 0.45;
      if (t < scene.start - 0.02 || t > scene.end + tailPad) continue;

      let sceneWeight = 1;
      if (scene.transitionIn === 'cross-fade') {
        sceneWeight *= smoothstep(scene.start, scene.start + 0.38, t);
      }
      result.push({ scene, sceneWeight });
    }
    return result;
  }

  private renderActiveScenes(
    ctx: CanvasRenderingContext2D,
    t: number,
    globalOpacity: number,
    cam: CinemaCameraState
  ): void {
    if (globalOpacity <= 0.005) return;
    const activeScenes = this.getScenesAtTime(t);
    for (const { scene, sceneWeight } of activeScenes) {
      const combinedAlpha = globalOpacity * sceneWeight;
      if (combinedAlpha <= 0.005) continue;

      for (const token of scene.tokens) {
        this.renderToken(ctx, scene, token, t, combinedAlpha, cam);
      }
    }
  }

  private computeBlinkMultiplier(token: OverlayToken, t: number): number {
    if (!token.blink || token.blink.length === 0) return 1;
    let mult = 1;
    for (const b of token.blink) {
      if (t >= b.start && t <= b.end) {
        const dur = Math.max(0.01, b.end - b.start);
        const localP = (t - b.start) / dur;
        const wave =
          dur > 0.45
            ? Math.abs(Math.sin(localP * dur * Math.PI * 5.5))
            : Math.sin(localP * Math.PI);
        const factor = 1 - (1 - clamp(b.minOpacity, 0, 1)) * wave;
        mult = Math.min(mult, factor);
      }
    }
    return mult;
  }

  private resolveWordByWord(token: OverlayToken): WordByWordConfig | null {
    if (token.wordByWord) {
      return token.wordByWord.enabled ? token.wordByWord : null;
    }
    if (token.wordStagger) {
      return {
        enabled: true,
        mode: 'even',
        wordDuration: 0.22,
        effect: 'pop-scale',
        layout: 'inline-center',
        blurPx: 3,
      };
    }
    return null;
  }

  private renderToken(
    ctx: CanvasRenderingContext2D,
    scene: OverlayScene,
    token: OverlayToken,
    t: number,
    sceneOpacity: number,
    cam: CinemaCameraState
  ): void {
    const animOut = token.animOut ?? 'fade';
    const inDur = Math.max(0.04, token.animInDuration ?? 0.28);
    const defaultOutDur =
      animOut === 'cut'
        ? 0
        : animOut === 'letter-shatter'
          ? 0.52
          : animOut === 'whip-blur'
            ? 0.26
            : animOut === 'cross-fade'
              ? 0.38
              : 0.22;
    const outDur = token.animOutDuration ?? defaultOutDur;

    if (t < token.start || t > token.end + 0.001) {
      return;
    }

    const scale = this.getScale();
    const posX = this.resolveX(token.x, scene.zone);
    const posY = this.resolveY(token.y);
    const align: TextAlignMode = token.align ?? 'center';
    const color = token.color || '#FFFFFF';
    const glowColor = token.glowColor || color;
    const glowBlur = (token.glowBlur ?? 14) * scale;
    const letterSpacing = (token.letterSpacing ?? 0) * scale;
    const scaleX = token.scaleX ?? 1;
    const fontSizePx = token.fontSize * scale;
    const fontSpec = buildCanvasFont(token.fontRole, fontSizePx, token.fontWeight, token.italic);

    const inProgress = clamp((t - token.start) / inDur, 0, 1);
    const isExiting = outDur > 0 && t > token.end - outDur;
    const outProgress = isExiting ? clamp((t - (token.end - outDur)) / outDur, 0, 1) : 0;
    const blinkMult = this.computeBlinkMultiplier(token, t);

    // Subtle organic 3D floating wave for each token when cinema3d is active
    const tokenPhase = (hashString(token.id) % 628) / 100;
    const waveFloatY = cam.active
      ? Math.sin(t * 1.35 + tokenPhase) * 3.2 * cam.intensity * scale
      : 0;

    // Special Exit 1: LETTER-SHATTER
    if (isExiting && animOut === 'letter-shatter') {
      this.renderLetterShatter(
        ctx,
        token,
        posX,
        posY + waveFloatY,
        align,
        fontSpec,
        fontSizePx,
        scaleX,
        letterSpacing,
        color,
        glowColor,
        glowBlur,
        outProgress,
        sceneOpacity * blinkMult
      );
      return;
    }

    // Special Exit 2: WHIP-BLUR
    if (isExiting && animOut === 'whip-blur') {
      this.renderWhipBlurExit(
        ctx,
        token,
        posX,
        posY + waveFloatY,
        align,
        fontSpec,
        fontSizePx,
        scaleX,
        letterSpacing,
        color,
        glowColor,
        glowBlur,
        outProgress,
        sceneOpacity * blinkMult
      );
      return;
    }

    // Standard exit alpha & scale
    let exitAlpha = 1;
    let exitScale = 1;
    if (isExiting && (animOut === 'fade' || animOut === 'cross-fade')) {
      exitAlpha = 1 - easeInCubic(outProgress);
      if (animOut === 'cross-fade') {
        exitScale = 1 + 0.03 * outProgress;
      }
    }

    // Word-by-word Zero-Layout-Jump Reveal Engine
    const wbw = this.resolveWordByWord(token);
    if (wbw) {
      this.renderWordByWordToken(
        ctx,
        token,
        wbw,
        t,
        posX,
        posY + waveFloatY,
        align,
        fontSpec,
        fontSizePx,
        scaleX,
        exitScale,
        letterSpacing,
        color,
        glowColor,
        glowBlur,
        outDur,
        sceneOpacity * exitAlpha * blinkMult,
        cam
      );
      return;
    }

    // Compute whole-token entry transform
    let entryAlpha = 1;
    let entryScale = 1;
    let offsetY = 0;

    switch (token.animIn) {
      case 'pop': {
        entryAlpha = smoothstep(0, 0.35, inProgress);
        entryScale = lerp(0.68, 1.0, easeOutBack(inProgress, 2.1));
        break;
      }
      case 'scale-pop': {
        entryAlpha = smoothstep(0, 0.32, inProgress);
        entryScale = lerp(1.42, 1.0, easeOutBack(inProgress, 1.45));
        break;
      }
      case 'fade': {
        entryAlpha = easeOutCubic(inProgress);
        break;
      }
      case 'slide-up': {
        entryAlpha = easeOutCubic(inProgress);
        offsetY = (1 - easeOutQuart(inProgress)) * 24 * scale;
        break;
      }
      case 'wipe-ltr':
      case 'glitch-wave':
      case 'rgb-split': {
        entryAlpha = smoothstep(0, 0.18, inProgress);
        break;
      }
    }

    const totalAlpha = clamp(sceneOpacity * entryAlpha * exitAlpha * blinkMult, 0, 1);
    if (totalAlpha <= 0.005) return;

    const totalScale = entryScale * exitScale;

    if (token.animIn === 'wipe-ltr' && inProgress < 0.999) {
      this.renderSoftWipeLtr(
        ctx,
        token,
        posX,
        posY + offsetY + waveFloatY,
        align,
        fontSpec,
        fontSizePx,
        scaleX,
        totalScale,
        letterSpacing,
        color,
        glowColor,
        glowBlur,
        inProgress,
        totalAlpha
      );
      return;
    }

    if (token.animIn === 'glitch-wave' && inProgress < 0.999) {
      this.renderGlitchWave(
        ctx,
        token,
        t,
        posX,
        posY + offsetY + waveFloatY,
        align,
        fontSpec,
        fontSizePx,
        scaleX,
        totalScale,
        letterSpacing,
        color,
        glowColor,
        glowBlur,
        inProgress,
        totalAlpha
      );
      return;
    }

    if (token.motionBlur && inProgress < 0.95) {
      const trailStrength = 1 - easeOutQuart(inProgress);
      for (let tap = 3; tap >= 1; tap--) {
        const tapOffset = tap * 9 * scale * trailStrength;
        this.drawCompleteTokenUnit(
          ctx,
          token,
          t,
          posX - (token.animIn === 'slide-up' ? 0 : tapOffset),
          posY + offsetY + waveFloatY + (token.animIn === 'slide-up' ? tapOffset : 0),
          align,
          fontSpec,
          fontSizePx,
          scaleX,
          totalScale,
          letterSpacing,
          color,
          glowColor,
          glowBlur * 0.6,
          totalAlpha * (0.18 / tap),
          0,
          cam
        );
      }
    }

    const rgbSplitPx =
      token.animIn === 'rgb-split'
        ? ((1 - easeOutQuart(inProgress)) * 22 + (token.motionBlur ? Math.sin(t * 26) * 2.2 : 0)) *
          scale
        : cam.active
          ? cam.chromaticPx
          : 0;

    this.drawCompleteTokenUnit(
      ctx,
      token,
      t,
      posX,
      posY + offsetY + waveFloatY,
      align,
      fontSpec,
      fontSizePx,
      scaleX,
      totalScale,
      letterSpacing,
      color,
      glowColor,
      glowBlur,
      totalAlpha,
      rgbSplitPx,
      cam
    );
  }

  // =========================================================================
  // WORD-BY-WORD REVEAL ENGINE (Zero Layout Jump: inline-center & stack-vertical)
  // =========================================================================
  private renderWordByWordToken(
    ctx: CanvasRenderingContext2D,
    token: OverlayToken,
    wbw: WordByWordConfig,
    t: number,
    posX: number,
    posY: number,
    align: TextAlignMode,
    fontSpec: string,
    fontSizePx: number,
    scaleX: number,
    exitScale: number,
    letterSpacing: number,
    color: string,
    glowColor: string,
    glowBlur: number,
    outDur: number,
    baseAlpha: number,
    cam: CinemaCameraState
  ): void {
    const words = token.text.trim().split(/\s+/).filter(Boolean);
    if (words.length === 0 || baseAlpha <= 0.005) return;

    const scale = this.getScale();
    const layout = wbw.layout ?? 'inline-center';
    const effect = wbw.effect ?? 'blur-fade';
    const wordDur = Math.max(0.04, wbw.wordDuration ?? 0.18);
    const maxBlurPx = Math.max(0, wbw.blurPx ?? 6) * scale;

    // 1. Optional Dual-Layer cursive script underneath word-by-word serif text
    if (token.dualLayer) {
      const dl = token.dualLayer;
      const dlIn = smoothstep(token.start, token.start + 0.35, t);
      ctx.save();
      ctx.translate(posX, posY + (dl.bgOffsetY ?? 2) * scale);
      ctx.scale(exitScale, exitScale);
      ctx.rotate(-0.032);
      ctx.font = `400 ${(dl.bgFontSize * scale).toFixed(2)}px ${DUAL_LAYER_SCRIPT_FAMILY}`;
      ctx.textBaseline = 'middle';
      this.drawMultiLayerGlowText(
        ctx,
        dl.bgText,
        0,
        0,
        align,
        0.5 * scale,
        hexToRgba(dl.bgColor, 0.94),
        dl.bgColor,
        24 * scale,
        baseAlpha * dlIn * 0.92
      );
      ctx.restore();
    }

    // 2. Resolve exact start timestamp for each word (supports mode: 'even' and 'custom')
    const wordStarts: number[] = new Array(words.length);
    const hasCustomTimings =
      wbw.mode === 'custom' && Array.isArray(wbw.timings) && wbw.timings.length > 0;

    if (hasCustomTimings && wbw.timings) {
      const firstT = wbw.timings[0];
      // Support both absolute timestamps (>= token.start) and relative offsets (starting near 0)
      const isRelative = firstT < token.start - 0.05;
      for (let i = 0; i < words.length; i++) {
        const rawT =
          i < wbw.timings.length
            ? wbw.timings[i]
            : wbw.timings[wbw.timings.length - 1] + (i - wbw.timings.length + 1) * 0.22;
        wordStarts[i] = isRelative ? token.start + rawT : rawT;
      }
    } else {
      const usableWindow = Math.max(0.12, token.end - token.start - outDur - wordDur);
      const staggerSpan =
        token.animInDuration && token.animInDuration >= 0.35
          ? Math.min(token.animInDuration, usableWindow)
          : Math.min(usableWindow * 0.72, Math.max(0.24, words.length * 0.19));

      for (let i = 0; i < words.length; i++) {
        wordStarts[i] =
          words.length > 1 ? token.start + (i / (words.length - 1)) * staggerSpan : token.start;
      }
    }

    // 3. Pre-measure ALL words to lock permanent layout coordinates (ZERO layout jump)
    ctx.save();
    ctx.font = fontSpec;
    ctx.textBaseline = 'middle';

    const wordWidths = words.map((w) => this.measureTrackedText(ctx, w, letterSpacing));
    const spaceW = ctx.measureText(' ').width + letterSpacing;
    const totalInlineW =
      wordWidths.reduce((acc, w) => acc + w, 0) + Math.max(0, words.length - 1) * spaceW;

    // Auto-fit long inline sentences cleanly inside viewport width (prevents clipping on 9:16 portrait)
    const fitScale =
      layout === 'inline-center'
        ? Math.min(1, (this.width * 0.9) / Math.max(1, totalInlineW * scaleX))
        : 1;

    const anchorCoords: Array<{ x: number; y: number }> = [];
    if (layout === 'stack-vertical') {
      const lineH = fontSizePx * 1.18;
      const totalH = (words.length - 1) * lineH;
      for (let i = 0; i < words.length; i++) {
        anchorCoords.push({
          x: 0,
          y: -totalH / 2 + i * lineH,
        });
      }
    } else {
      let cursorX =
        align === 'center' ? -totalInlineW / 2 : align === 'right' ? -totalInlineW : 0;
      for (let i = 0; i < words.length; i++) {
        anchorCoords.push({
          x: cursorX + wordWidths[i] / 2,
          y: 0,
        });
        cursorX += wordWidths[i] + spaceW;
      }
    }

    // 4. Draw each revealed word at its fixed permanent anchor
    ctx.translate(posX, posY);
    ctx.scale(scaleX * exitScale * fitScale, exitScale * fitScale);

    const tokenSeedPhase = (hashString(token.id) % 628) / 100;

    for (let i = 0; i < words.length; i++) {
      const localT = t - wordStarts[i];
      if (localT < 0) continue;

      const wp = clamp(localT / wordDur, 0, 1);
      const anchor = anchorCoords[i];

      let wAlpha = baseAlpha;
      let wScale = 1;
      let wOffsetY = 0;
      let wBlur = 0;
      let glowMult = 1;

      switch (effect) {
        case 'blur-fade': {
          wAlpha = baseAlpha * easeOutCubic(wp);
          wScale = lerp(1.06, 1.0, easeOutCubic(wp));
          wBlur = maxBlurPx * (1 - easeOutQuart(wp));
          glowMult = 1 + 0.35 * (1 - wp);
          break;
        }
        case 'pop-scale': {
          wAlpha = baseAlpha * smoothstep(0, 0.38, wp);
          wScale = lerp(0.58, 1.0, easeOutBack(wp, 2.2));
          wBlur = maxBlurPx * 0.45 * (1 - easeOutCubic(wp));
          glowMult = 1 + 0.5 * (1 - easeOutCubic(wp));
          break;
        }
        case 'slide-up': {
          wAlpha = baseAlpha * easeOutCubic(wp);
          wOffsetY = (1 - easeOutQuart(wp)) * 18 * scale;
          wBlur = maxBlurPx * 0.7 * (1 - easeOutCubic(wp));
          break;
        }
        case 'glow-surge': {
          const surge = Math.sin(wp * Math.PI);
          wAlpha = baseAlpha * easeOutCubic(wp);
          wScale = 1 + 0.095 * surge;
          wBlur = maxBlurPx * 0.85 * (1 - easeOutQuart(wp));
          glowMult = 1 + 1.65 * surge;
          break;
        }
      }

      // Gentle traveling 3D ocean-breath wave across words when cinema3d is enabled
      const wordWaveY = cam.active
        ? Math.sin(t * 1.55 + tokenSeedPhase + i * 0.55) * 2.6 * cam.intensity * scale
        : 0;
      const wordWaveRot = cam.active
        ? Math.cos(t * 1.18 + tokenSeedPhase + i * 0.48) * 0.012 * cam.intensity
        : 0;

      ctx.save();
      ctx.translate(anchor.x, anchor.y + wOffsetY + wordWaveY);
      if (Math.abs(wordWaveRot) > 0.0005) {
        ctx.rotate(wordWaveRot);
      }
      ctx.scale(wScale, wScale);
      ctx.font = fontSpec;
      ctx.textBaseline = 'middle';

      if (wBlur > 0.28) {
        ctx.filter = `blur(${wBlur.toFixed(2)}px)`;
      }

      // Dynamic 3D depth separation drop shadow opposite camera sway
      if (cam.active && cam.parallaxDepth > 0.05) {
        ctx.save();
        ctx.globalAlpha = clamp(wAlpha * 0.42, 0, 0.55);
        ctx.fillStyle = 'rgba(0, 0, 0, 0.65)';
        this.fillTrackedText(
          ctx,
          words[i],
          -cam.swayX * 0.16 * cam.parallaxDepth,
          -cam.swayY * 0.16 * cam.parallaxDepth + 2 * scale,
          layout === 'stack-vertical' ? align : 'center',
          letterSpacing
        );
        ctx.restore();
      }

      // Subtle anamorphic optical RGB edge shimmer
      if (cam.active && cam.chromaticPx > 0.45 && wp > 0.35) {
        const cShift = cam.chromaticPx / Math.max(0.3, scaleX * fitScale);
        ctx.save();
        ctx.globalAlpha = clamp(wAlpha * 0.32, 0, 0.45);
        ctx.fillStyle = '#FF2A6D';
        this.fillTrackedText(
          ctx,
          words[i],
          -cShift,
          0,
          layout === 'stack-vertical' ? align : 'center',
          letterSpacing
        );
        ctx.fillStyle = '#05D9E8';
        this.fillTrackedText(
          ctx,
          words[i],
          cShift,
          0,
          layout === 'stack-vertical' ? align : 'center',
          letterSpacing
        );
        ctx.restore();
      }

      if (token.dualLayer) {
        ctx.save();
        ctx.globalAlpha = clamp(wAlpha * 0.78, 0, 1);
        ctx.shadowColor = 'rgba(0, 0, 0, 0.92)';
        ctx.shadowBlur = 8 * scale;
        ctx.fillStyle = 'rgba(0, 0, 0, 0.45)';
        this.fillTrackedText(
          ctx,
          words[i],
          0,
          1.2 * scale,
          layout === 'stack-vertical' ? align : 'center',
          letterSpacing
        );
        ctx.restore();
      }

      this.drawMultiLayerGlowText(
        ctx,
        words[i],
        0,
        0,
        layout === 'stack-vertical' ? align : 'center',
        letterSpacing,
        color,
        glowColor,
        glowBlur * glowMult,
        wAlpha
      );
      ctx.restore();
    }

    if (token.subText) {
      const subY =
        layout === 'stack-vertical'
          ? ((words.length - 1) * fontSizePx * 1.18) / 2 + fontSizePx * 0.9
          : fontSizePx * 0.78 + 6 * scale;
      const subSize = Math.max(10 * scale, fontSizePx * 0.44);
      const subAlpha = baseAlpha * smoothstep(token.start, token.start + 0.35, t) * 0.85;
      ctx.font = buildCanvasFont(token.fontRole, subSize, 600, token.italic);
      this.drawMultiLayerGlowText(
        ctx,
        token.subText,
        0,
        subY,
        align,
        1.4 * scale,
        hexToRgba(color, 0.85),
        glowColor,
        glowBlur * 0.6,
        subAlpha
      );
    }

    ctx.restore();
  }

  /**
   * Draws dualLayer under-script (if configured), RGB-split ghosts (if active),
   * dynamic 3D depth shadow, main multi-layer glowing text, and optional subText annotation.
   */
  private drawCompleteTokenUnit(
    ctx: CanvasRenderingContext2D,
    token: OverlayToken,
    _t: number,
    posX: number,
    posY: number,
    align: TextAlignMode,
    fontSpec: string,
    fontSizePx: number,
    scaleX: number,
    uniformScale: number,
    letterSpacing: number,
    color: string,
    glowColor: string,
    glowBlur: number,
    alpha: number,
    rgbSplitPx: number,
    cam?: CinemaCameraState
  ): void {
    if (alpha <= 0.005) return;
    const scale = this.getScale();

    ctx.save();
    ctx.translate(posX, posY);
    ctx.scale(uniformScale, uniformScale);

    // 1. Optional Dual-Layer glowing cursive script behind main serif text
    if (token.dualLayer) {
      const dl = token.dualLayer;
      const bgSize = dl.bgFontSize * scale;
      const bgOffsetY = (dl.bgOffsetY ?? 2) * scale;
      ctx.save();
      ctx.translate(0, bgOffsetY);
      ctx.rotate(-0.032);
      ctx.font = `400 ${bgSize.toFixed(2)}px ${DUAL_LAYER_SCRIPT_FAMILY}`;
      ctx.textBaseline = 'middle';

      this.drawMultiLayerGlowText(
        ctx,
        dl.bgText,
        0,
        0,
        align,
        0.5 * scale,
        hexToRgba(dl.bgColor, 0.94),
        dl.bgColor,
        24 * scale,
        alpha * 0.92
      );
      ctx.restore();
    }

    ctx.save();
    ctx.scale(scaleX, 1);
    ctx.font = fontSpec;
    ctx.textBaseline = 'middle';

    // Dynamic 3D parallax drop shadow when cinema3d is active
    if (cam?.active && cam.parallaxDepth > 0.05) {
      const invScaleX = 1 / Math.max(0.2, scaleX);
      ctx.save();
      ctx.globalAlpha = clamp(alpha * 0.4, 0, 0.55);
      ctx.fillStyle = 'rgba(0, 0, 0, 0.65)';
      this.fillTrackedText(
        ctx,
        token.text,
        -cam.swayX * 0.16 * cam.parallaxDepth * invScaleX,
        -cam.swayY * 0.16 * cam.parallaxDepth + 2 * scale,
        align,
        letterSpacing
      );
      ctx.restore();
    }

    // 2. Optional RGB-Split / Anamorphic optical chromatic channels
    if (Math.abs(rgbSplitPx) > 0.4) {
      const invScaleX = 1 / Math.max(0.2, scaleX);
      const isStrongGlitch = token.animIn === 'rgb-split' || Math.abs(rgbSplitPx) > 3.5 * scale;
      ctx.save();
      ctx.globalAlpha = alpha * (isStrongGlitch ? 0.78 : 0.34);
      ctx.shadowColor = '#FF1E56';
      ctx.shadowBlur = (isStrongGlitch ? 10 : 4) * scale;
      ctx.fillStyle = '#FF1E56';
      this.fillTrackedText(
        ctx,
        token.text,
        -rgbSplitPx * invScaleX,
        isStrongGlitch ? -1.2 * scale : 0,
        align,
        letterSpacing
      );

      ctx.shadowColor = '#00F5D4';
      ctx.shadowBlur = (isStrongGlitch ? 10 : 4) * scale;
      ctx.fillStyle = '#00F5D4';
      this.fillTrackedText(
        ctx,
        token.text,
        rgbSplitPx * invScaleX,
        isStrongGlitch ? 1.2 * scale : 0,
        align,
        letterSpacing
      );
      ctx.restore();
    }

    if (token.dualLayer) {
      ctx.save();
      ctx.globalAlpha = alpha * 0.78;
      ctx.shadowColor = 'rgba(0, 0, 0, 0.92)';
      ctx.shadowBlur = 8 * scale;
      ctx.fillStyle = 'rgba(0, 0, 0, 0.45)';
      this.fillTrackedText(ctx, token.text, 0, 1.2 * scale, align, letterSpacing);
      ctx.restore();
    }

    // 3. Multi-Layer Outer Glow + Crisp Foreground Fill
    this.drawMultiLayerGlowText(
      ctx,
      token.text,
      0,
      0,
      align,
      letterSpacing,
      color,
      glowColor,
      glowBlur,
      alpha
    );
    ctx.restore();

    // 4. Optional subText annotation
    if (token.subText) {
      const subSize = Math.max(10 * scale, fontSizePx * 0.44);
      const subRole: FontRole = token.fontRole === 'script' ? 'serif' : token.fontRole;
      ctx.save();
      ctx.font = buildCanvasFont(subRole, subSize, 500, token.italic);
      ctx.textBaseline = 'middle';
      this.drawMultiLayerGlowText(
        ctx,
        token.subText,
        0,
        fontSizePx * 0.76 + 6 * scale,
        align,
        1.4 * scale,
        hexToRgba(color, 0.86),
        glowColor,
        glowBlur * 0.65,
        alpha * 0.88
      );
      ctx.restore();
    }

    ctx.restore();
  }

  private drawMultiLayerGlowText(
    ctx: CanvasRenderingContext2D,
    text: string,
    x: number,
    y: number,
    align: TextAlignMode,
    letterSpacing: number,
    color: string,
    glowColor: string,
    glowBlur: number,
    alpha: number
  ): void {
    if (!text || alpha <= 0.004) return;

    if (glowBlur > 0.5) {
      ctx.save();
      ctx.globalAlpha = clamp(alpha * 0.42, 0, 1);
      ctx.shadowColor = glowColor;
      ctx.shadowBlur = glowBlur * 2.1;
      ctx.fillStyle = glowColor;
      this.fillTrackedText(ctx, text, x, y, align, letterSpacing);
      ctx.restore();

      ctx.save();
      ctx.globalAlpha = clamp(alpha * 0.72, 0, 1);
      ctx.shadowColor = glowColor;
      ctx.shadowBlur = glowBlur * 0.95;
      ctx.fillStyle = color;
      this.fillTrackedText(ctx, text, x, y, align, letterSpacing);
      ctx.restore();
    }

    ctx.save();
    ctx.globalAlpha = clamp(alpha, 0, 1);
    ctx.shadowColor = glowColor;
    ctx.shadowBlur = glowBlur > 0.5 ? glowBlur * 0.32 : 0;
    ctx.fillStyle = color;
    this.fillTrackedText(ctx, text, x, y, align, letterSpacing);
    ctx.restore();
  }

  private renderSoftWipeLtr(
    mainCtx: CanvasRenderingContext2D,
    token: OverlayToken,
    posX: number,
    posY: number,
    align: TextAlignMode,
    fontSpec: string,
    fontSizePx: number,
    scaleX: number,
    uniformScale: number,
    letterSpacing: number,
    color: string,
    glowColor: string,
    glowBlur: number,
    inProgress: number,
    alpha: number
  ): void {
    const { fxCtx, fxCanvas, width: W, height: H } = this;
    const scale = this.getScale();

    fxCtx.save();
    fxCtx.clearRect(0, 0, W, H);

    fxCtx.font = fontSpec;
    const rawW = this.measureTrackedText(fxCtx, token.text, letterSpacing) * scaleX * uniformScale;
    const pad = Math.max(36 * scale, glowBlur * 2.4);
    const leftEdge =
      align === 'left'
        ? posX - pad
        : align === 'right'
          ? posX - rawW - pad
          : posX - rawW / 2 - pad;
    const rightEdge = leftEdge + rawW + pad * 2;

    this.drawCompleteTokenUnit(
      fxCtx,
      token,
      0,
      posX,
      posY,
      align,
      fontSpec,
      fontSizePx,
      scaleX,
      uniformScale,
      letterSpacing,
      color,
      glowColor,
      glowBlur,
      alpha,
      0
    );

    const feather = Math.max(24 * scale, (rightEdge - leftEdge) * 0.18);
    const sweepX = lerp(leftEdge - feather, rightEdge + feather, easeOutCubic(inProgress));
    const maskGrad = fxCtx.createLinearGradient(sweepX - feather, 0, sweepX + feather, 0);
    maskGrad.addColorStop(0, 'rgba(0, 0, 0, 1)');
    maskGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');

    fxCtx.globalCompositeOperation = 'destination-in';
    fxCtx.fillStyle = maskGrad;
    fxCtx.fillRect(0, 0, W, H);
    fxCtx.restore();

    mainCtx.drawImage(fxCanvas, 0, 0);
  }

  private renderGlitchWave(
    mainCtx: CanvasRenderingContext2D,
    token: OverlayToken,
    t: number,
    posX: number,
    posY: number,
    align: TextAlignMode,
    fontSpec: string,
    fontSizePx: number,
    scaleX: number,
    uniformScale: number,
    letterSpacing: number,
    color: string,
    glowColor: string,
    glowBlur: number,
    inProgress: number,
    alpha: number
  ): void {
    const { fxCtx, fxCanvas, width: W, height: H } = this;
    const scale = this.getScale();
    const glitchIntensity = 1 - easeOutCubic(inProgress);

    fxCtx.save();
    fxCtx.clearRect(0, 0, W, H);
    this.drawCompleteTokenUnit(
      fxCtx,
      token,
      t,
      posX,
      posY,
      align,
      fontSpec,
      fontSizePx,
      scaleX,
      uniformScale,
      letterSpacing,
      color,
      glowColor,
      glowBlur,
      alpha,
      glitchIntensity * 12 * scale
    );
    fxCtx.restore();

    const bandHalfH = Math.max(fontSizePx * 1.9, 90 * scale);
    const bandTop = clamp(Math.floor(posY - bandHalfH), 0, H);
    const bandBottom = clamp(Math.ceil(posY + bandHalfH), 0, H);
    const totalBandH = Math.max(1, bandBottom - bandTop);
    const slices = 12;
    const sliceH = Math.ceil(totalBandH / slices);
    const baseSeed = (this.script.meta.background.seed ^ hashString(token.id)) >>> 0;
    const stepTick = Math.floor(t * 24);

    mainCtx.save();
    for (let s = 0; s < slices; s++) {
      const sy = bandTop + s * sliceH;
      const sh = Math.min(sliceH, H - sy);
      if (sh <= 0) continue;

      const sliceRand = createSeededRandom(baseSeed + s * 7919 + stepTick * 104729);
      const wave = Math.sin(s * 1.35 + t * 34) * 18 + (sliceRand() - 0.5) * 34;
      const dx = wave * glitchIntensity * scale;

      mainCtx.drawImage(fxCanvas, 0, sy, W, sh, dx, sy, W, sh);
    }
    mainCtx.restore();
  }

  private renderLetterShatter(
    ctx: CanvasRenderingContext2D,
    token: OverlayToken,
    posX: number,
    posY: number,
    align: TextAlignMode,
    fontSpec: string,
    fontSizePx: number,
    scaleX: number,
    letterSpacing: number,
    color: string,
    glowColor: string,
    glowBlur: number,
    outProgress: number,
    baseAlpha: number
  ): void {
    const scale = this.getScale();
    const p = clamp(outProgress, 0, 1);
    if (p >= 0.999 || baseAlpha <= 0.005) return;

    if (token.dualLayer) {
      const dl = token.dualLayer;
      const bgAlpha = baseAlpha * Math.pow(1 - p, 2.0) * 0.9;
      if (bgAlpha > 0.01) {
        ctx.save();
        ctx.translate(posX, posY + (dl.bgOffsetY ?? 2) * scale);
        const expand = 1 + p * 0.22;
        ctx.scale(expand, expand);
        ctx.rotate(-0.032);
        ctx.font = `400 ${(dl.bgFontSize * scale).toFixed(2)}px ${DUAL_LAYER_SCRIPT_FAMILY}`;
        ctx.textBaseline = 'middle';
        this.drawMultiLayerGlowText(
          ctx,
          dl.bgText,
          0,
          0,
          align,
          0.5 * scale,
          hexToRgba(dl.bgColor, 0.9),
          dl.bgColor,
          24 * scale,
          bgAlpha
        );
        ctx.restore();
      }
    }

    const graphemes = splitGraphemes(token.text);
    if (graphemes.length === 0) return;

    ctx.save();
    ctx.font = fontSpec;
    ctx.textBaseline = 'middle';

    const charWidths = graphemes.map((g) => ctx.measureText(g).width * scaleX);
    const effSpacing = letterSpacing * scaleX;
    const totalW =
      charWidths.reduce((a, b) => a + b, 0) + Math.max(0, graphemes.length - 1) * effSpacing;

    let cursorX =
      align === 'center' ? posX - totalW / 2 : align === 'right' ? posX - totalW : posX;

    const tokenSeed = (this.script.meta.background.seed ^ hashString(token.id)) >>> 0;
    const easedP = easeOutCubic(p);

    for (let i = 0; i < graphemes.length; i++) {
      const g = graphemes[i];
      const cw = charWidths[i];
      const charCenterX = cursorX + cw / 2;
      cursorX += cw + effSpacing;

      if (g.trim().length === 0) continue;

      const rand = createSeededRandom(tokenSeed + i * 2654435761);
      const spreadBias = graphemes.length > 1 ? i / (graphemes.length - 1) - 0.5 : 0;
      const vx = (spreadBias * 185 + (rand() - 0.5) * 135) * scale;
      const vy = (-105 + rand() * 175) * scale;
      const gravity = 195 * scale;
      const spin = (rand() - 0.5) * 5.4;

      const cx = charCenterX + vx * easedP;
      const cy = posY + vy * easedP + 0.5 * gravity * p * p;
      const rot = spin * easedP;
      const charScale = Math.max(0.18, 1 + 0.14 * Math.sin(p * Math.PI) - 0.42 * p);
      const charAlpha = baseAlpha * Math.pow(1 - p, 1.55);

      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(rot);
      ctx.scale(scaleX * charScale, charScale);
      ctx.font = fontSpec;
      ctx.textBaseline = 'middle';

      this.drawMultiLayerGlowText(
        ctx,
        g,
        0,
        0,
        'center',
        0,
        color,
        glowColor,
        glowBlur * (1 + 0.4 * (1 - p)),
        charAlpha
      );
      ctx.restore();

      if (i % 3 === 0 && charAlpha > 0.08) {
        this.drawFourPointStar(
          ctx,
          cx + vx * 0.08,
          cy - fontSizePx * 0.25,
          3.8 * scale * (1 - p),
          0.18,
          rot * 1.5,
          '#FFFFFF',
          glowColor,
          charAlpha * 0.75
        );
      }
    }

    ctx.restore();
  }

  private renderWhipBlurExit(
    ctx: CanvasRenderingContext2D,
    token: OverlayToken,
    posX: number,
    posY: number,
    align: TextAlignMode,
    fontSpec: string,
    fontSizePx: number,
    scaleX: number,
    letterSpacing: number,
    color: string,
    glowColor: string,
    glowBlur: number,
    outProgress: number,
    baseAlpha: number
  ): void {
    const scale = this.getScale();
    const p = clamp(outProgress, 0, 1);
    const whipDist = Math.pow(p, 2.3) * 290 * scale;
    const taps = 7;

    for (let i = 0; i < taps; i++) {
      const tapRatio = i / (taps - 1);
      const dx = whipDist * (0.45 + 0.85 * tapRatio);
      const stretchX = scaleX * (1 + p * 0.65 * tapRatio);
      const tapAlpha = (baseAlpha * (1 - p) * (1 - tapRatio * 0.55)) / (taps * 0.42);

      this.drawCompleteTokenUnit(
        ctx,
        token,
        0,
        posX + dx,
        posY,
        align,
        fontSpec,
        fontSizePx,
        stretchX,
        1,
        letterSpacing,
        color,
        glowColor,
        glowBlur * 0.7,
        clamp(tapAlpha, 0, 1),
        p * 10 * scale
      );
    }
  }

  // =========================================================================
  // LOW-LEVEL TRACKED TEXT MEASUREMENT & DRAWING
  // =========================================================================
  private measureTrackedText(
    ctx: CanvasRenderingContext2D,
    text: string,
    letterSpacing: number
  ): number {
    if (!text) return 0;
    if (Math.abs(letterSpacing) < 0.05) {
      return ctx.measureText(text).width;
    }
    const graphemes = splitGraphemes(text);
    let total = 0;
    for (let i = 0; i < graphemes.length; i++) {
      total += ctx.measureText(graphemes[i]).width;
    }
    return total + Math.max(0, graphemes.length - 1) * letterSpacing;
  }

  private fillTrackedText(
    ctx: CanvasRenderingContext2D,
    text: string,
    x: number,
    y: number,
    align: TextAlignMode,
    letterSpacing: number
  ): void {
    if (!text) return;
    if (Math.abs(letterSpacing) < 0.05) {
      ctx.textAlign = align;
      ctx.fillText(text, x, y);
      return;
    }

    const graphemes = splitGraphemes(text);
    const widths = graphemes.map((g) => ctx.measureText(g).width);
    const totalW =
      widths.reduce((acc, w) => acc + w, 0) + Math.max(0, graphemes.length - 1) * letterSpacing;

    let cursorX = align === 'center' ? x - totalW / 2 : align === 'right' ? x - totalW : x;
    ctx.textAlign = 'left';
    for (let i = 0; i < graphemes.length; i++) {
      ctx.fillText(graphemes[i], cursorX, y);
      cursorX += widths[i] + letterSpacing;
    }
  }
}
