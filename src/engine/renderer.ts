import type {
  FontRole,
  OverlayScene,
  OverlayScript,
  OverlayToken,
  SpotifyTrack,
  TextAlignMode,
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

interface StarParticle {
  x0: number;
  y0: number;
  radius: number;
  baseAlpha: number;
  speedMult: number;
  driftX: number;
  twinkleFreq: number;
  twinklePhase: number;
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

  private stars: StarParticle[] = [];
  private sparkles: SparkleDiamond[] = [];
  private bokehOrbs: BokehOrb[] = [];
  private rainBeads: RainBead[] = [];
  private rainStreaks: RainStreak[] = [];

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
    const rand = createSeededRandom(bg.seed || 2026);

    // 1. Deterministic stars / dust particles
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
  }

  private getScale(): number {
    const designW = this.script.meta.width || 1024;
    const designH = this.script.meta.height || 576;
    return Math.min(this.width / designW, this.height / designH);
  }

  private resolveX(x: number, zone?: OverlayScene['zone']): number {
    const designW = this.script.meta.width || 1024;
    let px = Math.abs(x) <= 1.5 ? x * this.width : (x / designW) * this.width;
    // Gentle zone guard if coordinates were authored normalized near center while zone explicitly offsets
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

    if (mode === 'spotify') {
      this.renderSpotifyMode(t);
    } else if (mode === 'aesthetic') {
      this.renderAestheticMode(t);
    } else {
      this.renderOverlayMode(t);
    }
  }

  // =========================================================================
  // MODE 1: OVERLAY (#000000 Pure Black for Screen / Lighten Blend)
  // =========================================================================
  private renderOverlayMode(t: number): void {
    const { ctx, width: W, height: H } = this;
    const bg = this.script.meta.background;
    const isTransparent = this.options.transparentComposite || bg.type === 'transparent';

    ctx.save();
    ctx.clearRect(0, 0, W, H);
    if (!isTransparent) {
      ctx.fillStyle = '#000000';
      ctx.fillRect(0, 0, W, H);
    }

    // Upward drifting white star/dust field (vy ≈ -8.5 px/s at 576p)
    this.drawStarField(ctx, t, 1.0);

    if (bg.sparkles) {
      this.drawSparkleDiamonds(ctx, t, 0.85, false);
    }

    this.renderActiveScenes(ctx, t, 1.0);

    if (!isTransparent && bg.vignette) {
      this.drawVignette(ctx, 0.45);
    }
    ctx.restore();
  }

  // =========================================================================
  // MODE 2: AESTHETIC (2-Phase Rap Kinetic + POV Rounded Glass Frame)
  // =========================================================================
  private renderAestheticMode(t: number): void {
    const { ctx, width: W, height: H } = this;
    const bg = this.script.meta.background;
    const isTransparent = this.options.transparentComposite || bg.type === 'transparent';

    ctx.save();
    ctx.clearRect(0, 0, W, H);

    if (!isTransparent) {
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

      if (bg.vignette !== false) {
        this.drawVignette(ctx, 0.58);
      }
    }

    // Light leak (warm crimson/amber glow at corners)
    if (bg.lightLeak !== false) {
      this.drawLightLeaks(ctx, t, isTransparent ? 0.65 : 0.88);
    }

    // Subtle dust stars
    this.drawStarField(ctx, t, 0.78);

    // Determine whether Rounded Glass Frame should display (supports per-scene override for 2-phase videos)
    const activeScenes = this.getScenesAtTime(t);
    let glassWeight = bg.glassFrame ? 1 : 0;
    if (activeScenes.length > 0) {
      const explicitScene = activeScenes.find((s) => s.scene.glassFrame !== undefined);
      if (explicitScene) {
        glassWeight = explicitScene.scene.glassFrame ? explicitScene.sceneWeight : 0;
      }
    }
    if (glassWeight > 0.01) {
      this.drawRoundedGlassFrame(ctx, t, glassWeight);
    }

    // Sparkle Diamonds + Bottom-left color-shifting star icon
    if (bg.sparkles !== false) {
      this.drawSparkleDiamonds(
        ctx,
        t,
        1.0,
        bg.bottomLeftStar !== false && glassWeight > 0.15
      );
    }

    // Raindrops if toggled on in aesthetic mode
    if (bg.raindrops) {
      this.drawRaindropsOnGlass(ctx, t, 0.85);
    }

    // Render kinetic / dual-layer / shatter lyrics
    this.renderActiveScenes(ctx, t, 1.0);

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

    ctx.restore();
  }

  // =========================================================================
  // MODE 3: SPOTIFY (Procedural Dark Spotify UI + Blur + Raindrops + 2-Line Glow)
  // =========================================================================
  private renderSpotifyMode(t: number): void {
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

    // Compute blur progression & outro unblur
    const blurIn = smoothstep(scrollDur - 0.08, scrollDur + 0.55, t);
    const outroStart = sp?.unblurOutro ? Math.max(scrollDur + 1.0, duration - 1.65) : Infinity;
    const blurOut = sp?.unblurOutro ? 1 - smoothstep(outroStart, duration - 0.2, t) : 1;
    const blurFactor = clamp(blurIn * blurOut, 0, 1);

    // 1. Render crisp dark-mode Spotify playlist UI to offscreen spotifyCanvas
    this.drawSpotifyPlaylistUI(spotifyCtx, t, playlist, activeIndex, scrollDur);

    // 2. Composite Spotify UI onto main stage with animated Gaussian Blur
    ctx.save();
    ctx.clearRect(0, 0, W, H);

    if (blurFactor > 0.015) {
      const blurPx = blurFactor * 14.5 * scale;
      const pad = Math.ceil(blurPx * 1.8);
      ctx.save();
      ctx.filter = `blur(${blurPx.toFixed(2)}px)`;
      ctx.drawImage(spotifyCanvas, -pad, -pad, W + pad * 2, H + pad * 2);
      ctx.restore();

      // Frosted dark glass tint for lyric contrast
      const glassGrad = ctx.createLinearGradient(0, 0, 0, H);
      glassGrad.addColorStop(0, `rgba(6, 10, 16, ${(0.52 * blurFactor).toFixed(3)})`);
      glassGrad.addColorStop(0.5, `rgba(8, 12, 20, ${(0.46 * blurFactor).toFixed(3)})`);
      glassGrad.addColorStop(1, `rgba(5, 8, 14, ${(0.62 * blurFactor).toFixed(3)})`);
      ctx.fillStyle = glassGrad;
      ctx.fillRect(0, 0, W, H);
    } else {
      ctx.drawImage(spotifyCanvas, 0, 0, W, H);
    }

    // 3. Keep floating Now-Playing Active Track Bar prominent & sharp!
    const barAppear = smoothstep(scrollDur * 0.58, scrollDur * 0.9, t);
    if (barAppear > 0.01) {
      this.drawSpotifyNowPlayingBar(ctx, t, activeTrack, barAppear, blurFactor);
    }

    // 4. Raindrops & sliding water streaks on frosted glass
    if (bg.raindrops !== false && blurFactor > 0.02) {
      this.drawRaindropsOnGlass(ctx, t, blurFactor);
    }

    // Subtle floating dust particles during lyric section
    if (bg.starCount > 0 && blurFactor > 0.05) {
      this.drawStarField(ctx, t, 0.45 * blurFactor);
    }

    // 5. Fixed Song Header (Rotating Star + SONG TITLE + — ARTIST —) & 2-Line Glowing Lyrics
    if (blurFactor > 0.03) {
      this.drawSpotifyCenterHeader(ctx, t, activeTrack, blurFactor);
      this.renderActiveScenes(ctx, t, blurFactor);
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

    ctx.restore();
  }

  // =========================================================================
  // GRAPHIC LAYERS (Stars, Sparkles, Glass Frame, Light Leak, Raindrops, Spotify UI)
  // =========================================================================
  private drawStarField(
    ctx: CanvasRenderingContext2D,
    t: number,
    opacityScale: number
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
      const x = (((s.x0 * W + vx * t) % W) + W) % W;
      const y = (((s.y0 * H + vy * t) % H) + H) % H;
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

    // Soft bloom halo
    const halo = ctx.createRadialGradient(0, 0, 0, 0, 0, outerR * 1.6);
    halo.addColorStop(0, hexToRgba(glowColor, 0.55));
    halo.addColorStop(0.5, hexToRgba(glowColor, 0.18));
    halo.addColorStop(1, hexToRgba(glowColor, 0));
    ctx.fillStyle = halo;
    ctx.beginPath();
    ctx.arc(0, 0, outerR * 1.6, 0, Math.PI * 2);
    ctx.fill();

    // 4-point concave diamond curve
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
      const pulse = 0.35 + 0.65 * Math.pow(0.5 + 0.5 * Math.sin(t * sp.pulseFreq + sp.pulsePhase), 1.7);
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

    // Signature color-shifting star icon in bottom-left corner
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

      // Cross-fade two palette stars for seamless hue transition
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
      // Companion mini sparkle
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

    // Drifting out-of-focus street/twilight bokeh lights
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
    const srcW =
      media instanceof HTMLVideoElement ? media.videoWidth : media.naturalWidth;
    const srcH =
      media instanceof HTMLVideoElement ? media.videoHeight : media.naturalHeight;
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
    // Top-right warm crimson/amber film light leak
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

    // Bottom-left soft rose/amber warm wash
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

    // Subtle frosted glass interior sheen
    roundedRectPath(ctx, padX, padY, fw, fh, radius);
    const fillGrad = ctx.createLinearGradient(padX, padY, padX + fw, padY + fh);
    fillGrad.addColorStop(0, 'rgba(255, 255, 255, 0.048)');
    fillGrad.addColorStop(0.5, 'rgba(255, 255, 255, 0.015)');
    fillGrad.addColorStop(1, 'rgba(255, 215, 200, 0.038)');
    ctx.fillStyle = fillGrad;
    ctx.fill();

    // Soft outer glow + thin specular border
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

    // Second pass crisp inner rim without shadow
    ctx.shadowBlur = 0;
    ctx.lineWidth = Math.max(0.8, 0.9 * scale);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.28)';
    roundedRectPath(ctx, padX + 1.5 * scale, padY + 1.5 * scale, fw - 3 * scale, fh - 3 * scale, Math.max(2, radius - 1.5 * scale));
    ctx.stroke();

    // Minimal POV Glass HUD accents (top-center pill & bottom-right tiny waveform bars)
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

    // 1. Sliding vertical rain streaks on glass
    for (let i = 0; i < this.rainStreaks.length; i++) {
      const st = this.rainStreaks[i];
      const len = st.length * scale;
      const totalSpan = H + len * 2;
      const headY = (((st.y0 * totalSpan + st.speedY * scale * t) % totalSpan) + totalSpan) % totalSpan - len;
      const baseX = st.x0 * W;
      const wobble = Math.sin(t * st.wobbleFreq + i) * st.wobbleAmp * scale;
      const headX = baseX + wobble;

      const grad = ctx.createLinearGradient(headX, headY - len, headX, headY);
      grad.addColorStop(0, 'rgba(220, 235, 255, 0)');
      grad.addColorStop(0.65, `rgba(215, 235, 255, ${(st.alpha * 0.55 * opacityScale).toFixed(3)})`);
      grad.addColorStop(1, `rgba(255, 255, 255, ${(st.alpha * 1.25 * opacityScale).toFixed(3)})`);

      ctx.strokeStyle = grad;
      ctx.lineWidth = st.width * scale;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(baseX, headY - len);
      ctx.quadraticCurveTo(baseX - wobble * 0.6, headY - len * 0.45, headX, headY);
      ctx.stroke();

      // Tiny bright droplet bead at the tip of the sliding streak
      ctx.fillStyle = `rgba(255, 255, 255, ${(st.alpha * 1.6 * opacityScale).toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(headX, headY, st.width * 1.15 * scale, 0, Math.PI * 2);
      ctx.fill();
    }

    // 2. Refractive glass water droplets (3D shaded beads)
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

      // Subtle outer drop shadow underneath droplet
      ctx.fillStyle = `rgba(0, 6, 16, ${(a * 0.34).toFixed(3)})`;
      ctx.beginPath();
      ctx.ellipse(0.5 * scale, 1.2 * scale, rx * 1.02, ry * 1.02, 0, 0, Math.PI * 2);
      ctx.fill();

      // Refractive interior gradient (dark upper lens -> bright lower caustic)
      const dropGrad = ctx.createLinearGradient(0, -ry, 0, ry);
      dropGrad.addColorStop(0, `rgba(12, 20, 34, ${(a * 0.55).toFixed(3)})`);
      dropGrad.addColorStop(0.52, `rgba(160, 195, 230, ${(a * 0.16).toFixed(3)})`);
      dropGrad.addColorStop(1, `rgba(235, 248, 255, ${(a * 0.68).toFixed(3)})`);
      ctx.fillStyle = dropGrad;
      ctx.beginPath();
      ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
      ctx.fill();

      // Delicate rim stroke
      ctx.strokeStyle = `rgba(255, 255, 255, ${(a * 0.32).toFixed(3)})`;
      ctx.lineWidth = Math.max(0.6, 0.75 * scale);
      ctx.stroke();

      // Crisp specular highlight dot at top-left
      ctx.fillStyle = `rgba(255, 255, 255, ${(Math.min(1, a * 1.25)).toFixed(3)})`;
      ctx.beginPath();
      ctx.ellipse(-rx * 0.32, -ry * 0.36, Math.max(0.7, rx * 0.26), Math.max(0.6, ry * 0.2), -0.35, 0, Math.PI * 2);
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

    // Dark Spotify background gradient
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

    // Top Playlist Header
    const playlistName =
      this.script.meta.spotify?.playlistTitle || 'Đêm Mưa Thành Phố • Sad Vibes';

    // Mini playlist cover square
    const headerCoverSize = 54 * scale;
    const hcx = leftX;
    const hcy = 26 * scale;
    roundedRectPath(sCtx, hcx, hcy, headerCoverSize, headerCoverSize, 8 * scale);
    const hcGrad = sCtx.createLinearGradient(hcx, hcy, hcx + headerCoverSize, hcy + headerCoverSize);
    hcGrad.addColorStop(0, headerTint);
    hcGrad.addColorStop(1, '#191414');
    sCtx.fillStyle = hcGrad;
    sCtx.fill();

    // Music note emblem inside cover
    sCtx.fillStyle = 'rgba(255,255,255,0.88)';
    sCtx.font = `700 ${(22 * scale).toFixed(1)}px ${UI_SANS_FAMILY}`;
    sCtx.textAlign = 'center';
    sCtx.textBaseline = 'middle';
    sCtx.fillText('♪', hcx + headerCoverSize / 2, hcy + headerCoverSize / 2 + 1 * scale);

    // Playlist Title & Spotify Sublabel
    sCtx.textAlign = 'left';
    sCtx.textBaseline = 'alphabetic';
    sCtx.fillStyle = 'rgba(255, 255, 255, 0.62)';
    sCtx.font = `600 ${(10.5 * scale).toFixed(1)}px ${UI_SANS_FAMILY}`;
    sCtx.fillText('SPOTIFY PLAYLIST • VIETNAMESE CHILL', hcx + headerCoverSize + 14 * scale, hcy + 18 * scale);

    sCtx.fillStyle = '#FFFFFF';
    sCtx.font = `800 ${(19.5 * scale).toFixed(1)}px ${UI_SANS_FAMILY}`;
    sCtx.fillText(playlistName, hcx + headerCoverSize + 14 * scale, hcy + 42 * scale);

    // Green Spotify Play FAB on right of header
    const fabR = 20 * scale;
    const fabX = leftX + containerW - fabR;
    const fabY = hcy + headerCoverSize / 2;
    sCtx.fillStyle = '#1DB954';
    sCtx.beginPath();
    sCtx.arc(fabX, fabY, fabR, 0, Math.PI * 2);
    sCtx.fill();

    // Play triangle inside FAB
    sCtx.fillStyle = '#000000';
    sCtx.beginPath();
    sCtx.moveTo(fabX - 4.5 * scale, fabY - 6.5 * scale);
    sCtx.lineTo(fabX + 7.5 * scale, fabY);
    sCtx.lineTo(fabX - 4.5 * scale, fabY + 6.5 * scale);
    sCtx.closePath();
    sCtx.fill();

    // Subtle divider line
    sCtx.fillStyle = 'rgba(255, 255, 255, 0.08)';
    sCtx.fillRect(leftX, headerH - 6 * scale, containerW, 1);

    // Track list fast-scroll kinematics
    const rowH = 58 * scale;
    const listTop = headerH + 4 * scale;
    const listVisibleH = H - listTop;
    const scrollPhase = clamp(t / Math.max(0.25, scrollDur * 0.8), 0, 1);
    const easedScroll = easeOutQuart(scrollPhase);
    const selectWeight = smoothstep(scrollDur * 0.68, scrollDur * 0.92, t);

    // Virtual loop of 2 cycles + target index so intro scrolls briskly through multiple items before stopping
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

      // Active row subtle card highlight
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

      // Cover thumbnail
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

      // Mini vinyl disc highlight inside thumbnail
      sCtx.strokeStyle = 'rgba(255,255,255,0.22)';
      sCtx.lineWidth = Math.max(0.8, 1 * scale);
      sCtx.beginPath();
      sCtx.arc(tx + thumbSize / 2, ty + thumbSize / 2, thumbSize * 0.26, 0, Math.PI * 2);
      sCtx.stroke();

      // Track Title (turns Spotify Green #1DB954 when selected)
      const textX = tx + thumbSize + 14 * scale;
      sCtx.textAlign = 'left';
      sCtx.textBaseline = 'alphabetic';
      sCtx.font = `700 ${(14.5 * scale).toFixed(1)}px ${UI_SANS_FAMILY}`;
      sCtx.fillStyle = activeBlend > 0.5 ? '#1DB954' : '#F4F4F5';
      sCtx.fillText(track.title, textX, rowY + 24 * scale);

      // HQ badge + Artist name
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

      // Right side: 3-bar green Equalizer if active, else duration + three dots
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

    // Subtle elevation shadow + glass pill
    ctx.shadowColor = 'rgba(0, 0, 0, 0.55)';
    ctx.shadowBlur = 18 * scale;
    roundedRectPath(ctx, bx, by, barW, barH, 11 * scale);
    ctx.fillStyle = blurFactor > 0.3 ? 'rgba(20, 24, 29, 0.88)' : 'rgba(24, 28, 32, 0.96)';
    ctx.fill();

    // Subtle emerald rim glow keeping active track bar sharp & prominent
    ctx.shadowBlur = 0;
    ctx.strokeStyle = `rgba(29, 185, 84, ${(0.28 + 0.16 * blurFactor).toFixed(3)})`;
    ctx.lineWidth = Math.max(1, 1.15 * scale);
    ctx.stroke();

    // Mini cover art
    const covS = 38 * scale;
    const cx = bx + 8 * scale;
    const cy = by + (barH - covS) / 2;
    roundedRectPath(ctx, cx, cy, covS, covS, 6 * scale);
    const cg = ctx.createLinearGradient(cx, cy, cx + covS, cy + covS);
    cg.addColorStop(0, track.coverColor || '#1DB954');
    cg.addColorStop(1, '#121212');
    ctx.fillStyle = cg;
    ctx.fill();

    // Active song title & artist
    const tx = cx + covS + 12 * scale;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = '#1DB954';
    ctx.font = `700 ${(13.5 * scale).toFixed(1)}px ${UI_SANS_FAMILY}`;
    ctx.fillText(track.title, tx, by + 23 * scale);

    ctx.fillStyle = '#D4D4D8';
    ctx.font = `500 ${(11 * scale).toFixed(1)}px ${UI_SANS_FAMILY}`;
    ctx.fillText(`${track.artist}  •  Đang phát`, tx, by + 39 * scale);

    // Right side equalizer + pause icon
    this.drawEqualizerBars(
      ctx,
      bx + barW - 56 * scale,
      by + barH / 2 + 7 * scale,
      scale,
      t,
      1.0
    );

    const px = bx + barW - 24 * scale;
    const py = by + barH / 2;
    ctx.fillStyle = '#FFFFFF';
    roundedRectPath(ctx, px - 5 * scale, py - 6.5 * scale, 3.2 * scale, 13 * scale, 1 * scale);
    ctx.fill();
    roundedRectPath(ctx, px + 1.8 * scale, py - 6.5 * scale, 3.2 * scale, 13 * scale, 1 * scale);
    ctx.fill();

    // Bottom green playback progress bar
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

    // Gently rotating mini 4-point star above title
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

    // Uppercase SONG TITLE
    const titleUpper = track.title.toLocaleUpperCase('vi-VN');
    ctx.font = `800 ${(16.5 * scale).toFixed(1)}px ${UI_SANS_FAMILY}`;
    ctx.textBaseline = 'middle';
    ctx.shadowColor = 'rgba(255, 255, 255, 0.45)';
    ctx.shadowBlur = 12 * scale;
    ctx.fillStyle = '#FFFFFF';
    this.fillTrackedText(ctx, titleUpper, cx, topY, 'center', 3.2 * scale);

    // — ARTIST —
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

    // Wide luminous cyan/emerald halo beam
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

    // Subtle overall flash peak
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
      // Allow a brief tail for cross-fade / letter-shatter / whip-blur tokens finishing right at scene.end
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
    globalOpacity: number
  ): void {
    if (globalOpacity <= 0.005) return;
    const activeScenes = this.getScenesAtTime(t);
    for (const { scene, sceneWeight } of activeScenes) {
      const combinedAlpha = globalOpacity * sceneWeight;
      if (combinedAlpha <= 0.005) continue;

      for (const token of scene.tokens) {
        this.renderToken(ctx, scene, token, t, combinedAlpha);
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
        // If interval is longer than 0.45s, pulse rhythmically (~6Hz vocal chop); otherwise single smooth dip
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

  private renderToken(
    ctx: CanvasRenderingContext2D,
    scene: OverlayScene,
    token: OverlayToken,
    t: number,
    sceneOpacity: number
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

    // Special Exit 1: LETTER-SHATTER (splits characters & flings them outward rotating)
    if (isExiting && animOut === 'letter-shatter') {
      this.renderLetterShatter(
        ctx,
        token,
        posX,
        posY,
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

    // Special Exit 2: WHIP-BLUR (ultra-fast directional motion streak transition)
    if (isExiting && animOut === 'whip-blur') {
      this.renderWhipBlurExit(
        ctx,
        token,
        posX,
        posY,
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

    // Compute standard exit alpha & offset
    let exitAlpha = 1;
    let exitScale = 1;
    if (isExiting) {
      if (animOut === 'fade' || animOut === 'cross-fade') {
        exitAlpha = 1 - easeInCubic(outProgress);
        if (animOut === 'cross-fade') {
          exitScale = 1 + 0.03 * outProgress;
        }
      }
    }

    // Compute entry transform (pop, fade, scale-pop, slide-up, wipe-ltr, glitch-wave, rgb-split)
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

    // Special Entry A: WIPE-LTR with soft feathered gradient edge
    if (token.animIn === 'wipe-ltr' && inProgress < 0.999) {
      this.renderSoftWipeLtr(
        ctx,
        token,
        posX,
        posY + offsetY,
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

    // Special Entry B: GLITCH-WAVE horizontal wave slices + chromatic fringe
    if (token.animIn === 'glitch-wave' && inProgress < 0.999) {
      this.renderGlitchWave(
        ctx,
        token,
        t,
        posX,
        posY + offsetY,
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

    // Word-by-word rhythmic reveal (ideal for Spotify 2-line chorus & beat-synced phrases)
    if (token.wordStagger) {
      this.renderWordStaggerToken(
        ctx,
        token,
        t,
        posX,
        posY + offsetY,
        align,
        fontSpec,
        fontSizePx,
        scaleX,
        exitScale,
        letterSpacing,
        color,
        glowColor,
        glowBlur,
        sceneOpacity * exitAlpha * blinkMult
      );
      return;
    }

    // Motion-blur ghost trail on kinetic entry
    if (token.motionBlur && inProgress < 0.95) {
      const trailStrength = 1 - easeOutQuart(inProgress);
      for (let tap = 3; tap >= 1; tap--) {
        const tapOffset = tap * 9 * scale * trailStrength;
        this.drawCompleteTokenUnit(
          ctx,
          token,
          t,
          posX - (token.animIn === 'slide-up' ? 0 : tapOffset),
          posY + offsetY + (token.animIn === 'slide-up' ? tapOffset : 0),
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
          0
        );
      }
    }

    const rgbSplitPx =
      token.animIn === 'rgb-split'
        ? ((1 - easeOutQuart(inProgress)) * 22 + (token.motionBlur ? Math.sin(t * 26) * 2.2 : 0)) *
          scale
        : 0;

    this.drawCompleteTokenUnit(
      ctx,
      token,
      t,
      posX,
      posY + offsetY,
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
      rgbSplitPx
    );
  }

  /**
   * Draws dualLayer under-script (if configured), RGB-split ghosts (if active),
   * main multi-layer glowing text, and optional subText annotation.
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
    rgbSplitPx: number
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

    // Apply horizontal condense/stretch scaleX for main typography
    ctx.save();
    ctx.scale(scaleX, 1);
    ctx.font = fontSpec;
    ctx.textBaseline = 'middle';

    // 2. Optional RGB-Split chromatic channels
    if (Math.abs(rgbSplitPx) > 0.35) {
      const invScaleX = 1 / Math.max(0.2, scaleX);
      ctx.save();
      ctx.globalAlpha = alpha * 0.78;
      ctx.shadowColor = '#FF1E56';
      ctx.shadowBlur = 10 * scale;
      ctx.fillStyle = '#FF1E56';
      this.fillTrackedText(ctx, token.text, -rgbSplitPx * invScaleX, -1.2 * scale, align, letterSpacing);

      ctx.shadowColor = '#00F5D4';
      ctx.shadowBlur = 10 * scale;
      ctx.fillStyle = '#00F5D4';
      this.fillTrackedText(ctx, token.text, rgbSplitPx * invScaleX, 1.2 * scale, align, letterSpacing);
      ctx.restore();
    }

    // Subtle dark readability cushion when dualLayer is underneath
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

    // 4. Optional subText annotation e.g. "(x2)", "[ echo ]", "<< >>"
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
      // Pass 1: Wide outer atmospheric bloom
      ctx.save();
      ctx.globalAlpha = clamp(alpha * 0.42, 0, 1);
      ctx.shadowColor = glowColor;
      ctx.shadowBlur = glowBlur * 2.1;
      ctx.fillStyle = glowColor;
      this.fillTrackedText(ctx, text, x, y, align, letterSpacing);
      ctx.restore();

      // Pass 2: Mid core neon/soft glow
      ctx.save();
      ctx.globalAlpha = clamp(alpha * 0.72, 0, 1);
      ctx.shadowColor = glowColor;
      ctx.shadowBlur = glowBlur * 0.95;
      ctx.fillStyle = color;
      this.fillTrackedText(ctx, text, x, y, align, letterSpacing);
      ctx.restore();
    }

    // Pass 3: Tight rim + razor-sharp glyph fill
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

    // Measure approximate horizontal span of the token so wipe sweeps cleanly across actual text width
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

    // Apply soft feathered linear-gradient alpha mask via destination-in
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

  private renderWordStaggerToken(
    ctx: CanvasRenderingContext2D,
    token: OverlayToken,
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
    baseAlpha: number
  ): void {
    const words = token.text.trim().split(/\s+/).filter(Boolean);
    if (words.length === 0 || baseAlpha <= 0.005) return;

    ctx.save();
    ctx.translate(posX, posY);
    ctx.scale(scaleX * exitScale, exitScale);
    ctx.font = fontSpec;
    ctx.textBaseline = 'middle';

    const spaceW = ctx.measureText(' ').width + letterSpacing;
    const wordWidths = words.map((w) => this.measureTrackedText(ctx, w, letterSpacing));
    const totalLineW =
      wordWidths.reduce((acc, w) => acc + w, 0) + Math.max(0, words.length - 1) * spaceW;

    let cursorX =
      align === 'center' ? -totalLineW / 2 : align === 'right' ? -totalLineW : 0;

    const staggerSpan =
      token.animInDuration ?? Math.min(1.15, Math.max(0.32, (token.end - token.start) * 0.52));
    const wordPopDur = 0.24;

    for (let i = 0; i < words.length; i++) {
      const wText = words[i];
      const wWidth = wordWidths[i];
      const wordCenterX = cursorX + wWidth / 2;

      const wordDelay = words.length > 1 ? (i / words.length) * staggerSpan : 0;
      const localT = t - (token.start + wordDelay);
      if (localT >= 0) {
        const wp = clamp(localT / wordPopDur, 0, 1);
        const wAlpha = baseAlpha * smoothstep(0, 0.42, wp);
        const wScale = lerp(0.74, 1.0, easeOutBack(wp, 1.9));
        const flashBoost = 1 + (1 - easeOutCubic(wp)) * 0.55;

        ctx.save();
        ctx.translate(wordCenterX, 0);
        ctx.scale(wScale, wScale);
        this.drawMultiLayerGlowText(
          ctx,
          wText,
          0,
          0,
          'center',
          letterSpacing,
          color,
          glowColor,
          glowBlur * flashBoost,
          wAlpha
        );
        ctx.restore();
      }

      cursorX += wWidth + spaceW;
    }

    if (token.subText) {
      const scale = this.getScale();
      const subSize = Math.max(10 * scale, fontSizePx * 0.44);
      ctx.font = buildCanvasFont(token.fontRole, subSize, 600, token.italic);
      this.drawMultiLayerGlowText(
        ctx,
        token.subText,
        0,
        fontSizePx * 0.78 + 6 * scale,
        align,
        1.4 * scale,
        hexToRgba(color, 0.85),
        glowColor,
        glowBlur * 0.6,
        baseAlpha * 0.85
      );
    }

    ctx.restore();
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

    // Fade & gently expand dualLayer background script if present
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
      align === 'center'
        ? posX - totalW / 2
        : align === 'right'
          ? posX - totalW
          : posX;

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

      // Micro sparkle shard on every 3rd shattered letter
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
