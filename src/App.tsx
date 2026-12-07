import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Cloud,
  Code2,
  Copy,
  Download,
  Film,
  Music,
  Pause,
  Play,
  RotateCcw,
  Sparkles,
  Trash2,
  Undo2,
  Wand2,
} from 'lucide-react';
import { KineticRenderer } from './engine/renderer';
import { preloadAllFonts } from './engine/fonts';
import { clamp } from './engine/prng';
import { STUDIO_PRESETS } from './presets';
import {
  parseAndValidateScriptJson,
  type OverlayScript,
  type RenderMode,
  type SchemaValidationError,
} from './types/overlay';
import { WaveformScrubber } from './components/WaveformScrubber';

type RightTab = 'director' | 'media' | 'tapsync';

interface ResolutionOption {
  label: string;
  width: number;
  height: number;
}

const RESOLUTIONS: ResolutionOption[] = [
  { label: '1024×576', width: 1024, height: 576 },
  { label: '780×576', width: 780, height: 576 },
  { label: '1920×1080', width: 1920, height: 1080 },
  { label: '1080×1920', width: 1080, height: 1920 },
];

function formatTimecode(sec: number): string {
  const safe = Math.max(0, sec);
  const mins = Math.floor(safe / 60);
  const rem = safe - mins * 60;
  const wholeSec = Math.floor(rem);
  const centis = Math.floor((rem - wholeSec + 1e-6) * 100);
  return `${String(mins).padStart(2, '0')}:${String(wholeSec).padStart(2, '0')}.${String(
    clamp(centis, 0, 99)
  ).padStart(2, '0')}`;
}

async function extractWaveformPeaks(file: File, barCount = 220): Promise<number[]> {
  const arrayBuf = await file.arrayBuffer();
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const audioCtx = new AudioCtx();
  try {
    const decoded = await audioCtx.decodeAudioData(arrayBuf);
    const channel = decoded.getChannelData(0);
    const blockSize = Math.max(1, Math.floor(channel.length / barCount));
    const rawPeaks: number[] = [];
    let maxPeak = 0.001;

    for (let i = 0; i < barCount; i++) {
      const start = i * blockSize;
      const end = Math.min(channel.length, start + blockSize);
      let sumSq = 0;
      let peak = 0;
      for (let j = start; j < end; j++) {
        const v = Math.abs(channel[j]);
        if (v > peak) peak = v;
        sumSq += v * v;
      }
      const rms = Math.sqrt(sumSq / Math.max(1, end - start));
      const blended = peak * 0.65 + rms * 0.35;
      if (blended > maxPeak) maxPeak = blended;
      rawPeaks.push(blended);
    }

    return rawPeaks.map((p) => clamp(p / maxPeak, 0.04, 1));
  } finally {
    await audioCtx.close().catch(() => undefined);
  }
}

const MODE_BADGE_STYLES: Record<RenderMode, string> = {
  overlay: 'border-zinc-600/70 bg-zinc-800/80 text-zinc-100',
  aesthetic: 'border-pink-500/40 bg-pink-500/15 text-pink-200',
  spotify: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300',
};

export const App: React.FC = () => {
  const initialPreset = STUDIO_PRESETS[0];
  const [activePresetId, setActivePresetId] = useState<string>(initialPreset.id);
  const [activeTab, setActiveTab] = useState<RightTab>('director');

  const [jsonText, setJsonText] = useState<string>(() =>
    JSON.stringify(initialPreset.script, null, 2)
  );
  const [activeScript, setActiveScript] = useState<OverlayScript>(initialPreset.script);
  const [validationErrors, setValidationErrors] = useState<SchemaValidationError[]>([]);

  const [previewWidth, setPreviewWidth] = useState<number>(initialPreset.script.meta.width);
  const [previewHeight, setPreviewHeight] = useState<number>(initialPreset.script.meta.height);

  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [currentTime, setCurrentTime] = useState<number>(0);
  const [fontsReady, setFontsReady] = useState<boolean>(false);

  // Local media preview state
  const [audioName, setAudioName] = useState<string | null>(null);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [waveformPeaks, setWaveformPeaks] = useState<number[] | null>(null);

  const [bgMediaName, setBgMediaName] = useState<string | null>(null);
  const [bgMediaType, setBgMediaType] = useState<'video' | 'image' | null>(null);
  const [bgMediaUrl, setBgMediaUrl] = useState<string | null>(null);

  // Tap-to-sync state
  const [taps, setTaps] = useState<number[]>([]);
  const [copiedLabel, setCopiedLabel] = useState<string | null>(null);

  // Refs for Canvas & playback engine
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const rendererRef = useRef<KineticRenderer | null>(null);
  const audioElRef = useRef<HTMLAudioElement | null>(null);
  const bgVideoElRef = useRef<HTMLVideoElement | null>(null);
  const bgImgElRef = useRef<HTMLImageElement | null>(null);

  const playClockRef = useRef<{ lastPerfNow: number; virtualTime: number }>({
    lastPerfNow: 0,
    virtualTime: 0,
  });

  // Preload Vietnamese Google Fonts once on mount
  useEffect(() => {
    let mounted = true;
    preloadAllFonts().then(() => {
      if (mounted) setFontsReady(true);
    });
    return () => {
      mounted = false;
    };
  }, []);

  // Initialize & synchronize KineticRenderer
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    if (!rendererRef.current) {
      rendererRef.current = new KineticRenderer(
        canvas,
        activeScript,
        previewWidth,
        previewHeight
      );
    } else {
      rendererRef.current.updateScript(activeScript, previewWidth, previewHeight);
    }

    const bgSource =
      bgMediaType === 'video'
        ? bgVideoElRef.current
        : bgMediaType === 'image'
          ? bgImgElRef.current
          : null;
    rendererRef.current.setOptions({ externalBgSource: bgSource });
    rendererRef.current.renderAtTime(currentTime);
  }, [activeScript, previewWidth, previewHeight, fontsReady, bgMediaType, bgMediaUrl]);

  // Re-render canvas whenever currentTime updates while paused
  useEffect(() => {
    if (!rendererRef.current) return;
    rendererRef.current.renderAtTime(currentTime);
  }, [currentTime]);

  // Cleanup object URLs on unmount or replacement
  useEffect(() => {
    return () => {
      if (audioUrl) URL.revokeObjectURL(audioUrl);
    };
  }, [audioUrl]);

  useEffect(() => {
    return () => {
      if (bgMediaUrl) URL.revokeObjectURL(bgMediaUrl);
    };
  }, [bgMediaUrl]);

  // Real-time playback loop (rAF)
  useEffect(() => {
    if (!isPlaying) return;

    const duration = Math.max(0.1, activeScript.meta.duration);
    playClockRef.current = {
      lastPerfNow: performance.now(),
      virtualTime: currentTime >= duration ? 0 : currentTime,
    };

    const audioEl = audioElRef.current;
    if (audioEl && audioUrl) {
      if (audioEl.currentTime >= duration) {
        audioEl.currentTime = 0;
      }
      audioEl.play().catch(() => undefined);
    }

    const bgVideo = bgVideoElRef.current;
    if (bgVideo && bgMediaType === 'video') {
      bgVideo.play().catch(() => undefined);
    }

    let rafId = 0;
    const tick = (now: number) => {
      let nextTime: number;
      if (audioEl && audioUrl && !audioEl.paused) {
        nextTime = audioEl.currentTime;
      } else {
        const dt = Math.min(0.1, (now - playClockRef.current.lastPerfNow) / 1000);
        playClockRef.current.lastPerfNow = now;
        playClockRef.current.virtualTime += dt;
        nextTime = playClockRef.current.virtualTime;
      }

      if (nextTime >= duration) {
        setCurrentTime(duration);
        setIsPlaying(false);
        if (audioEl) audioEl.pause();
        if (bgVideo) bgVideo.pause();
        return;
      }

      setCurrentTime(nextTime);
      if (rendererRef.current) {
        rendererRef.current.renderAtTime(nextTime);
      }
      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(rafId);
      if (audioEl) audioEl.pause();
      if (bgVideo) bgVideo.pause();
    };
  }, [isPlaying, activeScript.meta.duration, audioUrl, bgMediaType]);

  const seekTo = useCallback(
    (timeSec: number) => {
      const clamped = clamp(timeSec, 0, Math.max(0.05, activeScript.meta.duration));
      setCurrentTime(clamped);
      playClockRef.current.virtualTime = clamped;

      if (audioElRef.current && audioUrl) {
        audioElRef.current.currentTime = clamped;
      }
      if (bgVideoElRef.current && bgMediaType === 'video' && bgVideoElRef.current.duration > 0) {
        bgVideoElRef.current.currentTime = clamped % bgVideoElRef.current.duration;
      }
    },
    [activeScript.meta.duration, audioUrl, bgMediaType]
  );

  const togglePlay = useCallback(() => {
    if (!isPlaying && currentTime >= activeScript.meta.duration - 0.02) {
      seekTo(0);
    }
    setIsPlaying((prev) => !prev);
  }, [isPlaying, currentTime, activeScript.meta.duration, seekTo]);

  const stepFrame = useCallback(
    (deltaFrames: number) => {
      setIsPlaying(false);
      const fps = Math.max(1, activeScript.meta.fps || 30);
      const currFrame = Math.round(currentTime * fps);
      const nextFrame = clamp(
        currFrame + deltaFrames,
        0,
        Math.ceil(activeScript.meta.duration * fps)
      );
      seekTo(nextFrame / fps);
    },
    [activeScript.meta.fps, activeScript.meta.duration, currentTime, seekTo]
  );

  // Handle JSON live edits
  const handleJsonChange = (nextText: string) => {
    setJsonText(nextText);
    const result = parseAndValidateScriptJson(nextText);
    if (result.valid) {
      setValidationErrors([]);
      setActiveScript(result.script);
    } else {
      setValidationErrors(result.errors);
    }
  };

  const handleSelectPreset = (presetId: string) => {
    const found = STUDIO_PRESETS.find((p) => p.id === presetId);
    if (!found) return;
    setIsPlaying(false);
    setActivePresetId(found.id);
    const formatted = JSON.stringify(found.script, null, 2);
    setJsonText(formatted);
    setValidationErrors([]);
    setActiveScript(found.script);
    setPreviewWidth(found.script.meta.width);
    setPreviewHeight(found.script.meta.height);
    seekTo(0);
  };

  const handleApplyResolutionToJson = (w: number, h: number) => {
    setPreviewWidth(w);
    setPreviewHeight(h);
    const res = parseAndValidateScriptJson(jsonText);
    if (res.valid) {
      const updated: OverlayScript = {
        ...res.script,
        meta: {
          ...res.script.meta,
          width: w,
          height: h,
        },
      };
      setActiveScript(updated);
      setJsonText(JSON.stringify(updated, null, 2));
    }
  };

  const handleFormatJson = () => {
    try {
      const parsed = JSON.parse(jsonText);
      setJsonText(JSON.stringify(parsed, null, 2));
    } catch {
      // Syntax error already shown in real-time validator banner
    }
  };

  const handleDownloadJson = () => {
    const blob = new Blob([jsonText], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'script.json';
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleAudioUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setIsPlaying(false);
    const nextUrl = URL.createObjectURL(file);
    setAudioUrl(nextUrl);
    setAudioName(file.name);
    try {
      const peaks = await extractWaveformPeaks(file);
      setWaveformPeaks(peaks);
    } catch {
      setWaveformPeaks(null);
    }
  };

  const handleBgUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const nextUrl = URL.createObjectURL(file);
    const isVid = file.type.startsWith('video/');
    setBgMediaName(file.name);
    setBgMediaType(isVid ? 'video' : 'image');
    setBgMediaUrl(nextUrl);
  };

  // Tap-to-Sync recording (accurate to 0.01s)
  const recordTap = useCallback(() => {
    const stamp = Number(currentTime.toFixed(2));
    setTaps((prev) => [...prev, stamp]);
  }, [currentTime]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'TEXTAREA' || tag === 'INPUT' || tag === 'SELECT') {
        return;
      }
      if (e.code === 'Space') {
        e.preventDefault();
        if (activeTab === 'tapsync') {
          if (!isPlaying) {
            setIsPlaying(true);
          } else {
            recordTap();
          }
        } else {
          togglePlay();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeTab, isPlaying, recordTap, togglePlay]);

  const copyToClipboard = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedLabel(label);
      setTimeout(() => setCopiedLabel(null), 1800);
    } catch {
      // Ignore clipboard restriction
    }
  };

  const fps = Math.max(1, activeScript.meta.fps || 30);
  const currentFrame = Math.round(currentTime * fps);
  const totalFrames = Math.ceil(activeScript.meta.duration * fps);
  const totalTokenCount = useMemo(
    () => activeScript.scenes.reduce((acc, s) => acc + s.tokens.length, 0),
    [activeScript]
  );
  const isPortrait = previewHeight > previewWidth;

  return (
    <div className="flex min-h-screen flex-col bg-[#090A0F] text-zinc-100">
      {/* Hidden media elements for local Web Studio preview */}
      {audioUrl && <audio ref={audioElRef} src={audioUrl} preload="auto" className="hidden" />}
      {bgMediaUrl && bgMediaType === 'video' && (
        <video
          ref={bgVideoElRef}
          src={bgMediaUrl}
          muted
          loop
          playsInline
          onLoadedData={() => {
            if (rendererRef.current) {
              rendererRef.current.setOptions({ externalBgSource: bgVideoElRef.current });
              rendererRef.current.renderAtTime(currentTime);
            }
          }}
          className="hidden"
        />
      )}
      {bgMediaUrl && bgMediaType === 'image' && (
        <img
          ref={bgImgElRef}
          src={bgMediaUrl}
          alt="Background preview"
          onLoad={() => {
            if (rendererRef.current) {
              rendererRef.current.setOptions({ externalBgSource: bgImgElRef.current });
              rendererRef.current.renderAtTime(currentTime);
            }
          }}
          className="hidden"
        />
      )}

      {/* Top Studio Header */}
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-800/80 bg-[#0C0E15]/90 px-5 py-3 backdrop-blur">
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-emerald-500/30 bg-gradient-to-br from-emerald-500/20 to-cyan-500/10 text-emerald-400">
            <Sparkles className="h-4 w-4" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-sm font-bold tracking-wide text-white">
                KINETIC LYRIC STUDIO
              </h1>
              <span
                className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider ${
                  MODE_BADGE_STYLES[activeScript.meta.mode]
                }`}
              >
                {activeScript.meta.mode}
              </span>
            </div>
            <p className="text-xs text-zinc-400">{activeScript.meta.title}</p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {STUDIO_PRESETS.map((preset) => {
            const selected = activePresetId === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                onClick={() => handleSelectPreset(preset.id)}
                className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition ${
                  selected
                    ? 'border-emerald-500/60 bg-emerald-500/15 text-emerald-200'
                    : 'border-zinc-800 bg-zinc-900/70 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200'
                }`}
              >
                {preset.label}
              </button>
            );
          })}
          <span className="hidden items-center gap-1.5 rounded-lg border border-cyan-500/25 bg-cyan-500/10 px-2.5 py-1.5 text-[11px] font-medium text-cyan-300 xl:inline-flex">
            <Cloud className="h-3.5 w-3.5" />
            100% GitHub Actions Render
          </span>
        </div>
      </header>

      {/* Main 2-Column Workspace */}
      <main className="mx-auto grid w-full max-w-[1600px] flex-1 grid-cols-1 gap-4 p-4 lg:grid-cols-12">
        {/* LEFT COLUMN: Canvas Preview + Transport + Web Audio Waveform */}
        <section className="flex flex-col gap-3 rounded-2xl border border-zinc-800/80 bg-[#0D1018] p-4 lg:col-span-7">
          {/* Aspect Ratio / Resolution Switcher */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="mr-1 text-xs font-medium text-zinc-400">Khung hình:</span>
              {RESOLUTIONS.map((res) => {
                const active =
                  previewWidth === res.width && previewHeight === res.height;
                return (
                  <button
                    key={res.label}
                    type="button"
                    onClick={() => handleApplyResolutionToJson(res.width, res.height)}
                    className={`rounded-md border px-2.5 py-1 font-mono text-xs transition ${
                      active
                        ? 'border-cyan-400/60 bg-cyan-500/15 text-cyan-200'
                        : 'border-zinc-800 bg-zinc-900/80 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200'
                    }`}
                  >
                    {res.label}
                  </button>
                );
              })}
            </div>

            <div className="flex items-center gap-2 text-xs text-zinc-400">
              <span
                className={`inline-block h-2 w-2 rounded-full ${
                  fontsReady ? 'bg-emerald-400' : 'animate-pulse bg-amber-400'
                }`}
              />
              <span>{fontsReady ? 'Fonts Tiếng Việt sẵn sàng' : 'Đang nạp Google Fonts...'}</span>
            </div>
          </div>

          {/* Stage Viewport */}
          <div className="relative flex min-h-[300px] flex-1 items-center justify-center overflow-hidden rounded-xl border border-zinc-800/90 bg-[#05060A] p-3">
            <div
              style={{
                aspectRatio: `${previewWidth} / ${previewHeight}`,
              }}
              className={`relative overflow-hidden rounded-lg shadow-2xl ring-1 ring-white/10 ${
                isPortrait ? 'h-[470px] max-h-full w-auto' : 'w-full max-w-full'
              }`}
            >
              <canvas
                ref={canvasRef}
                width={previewWidth}
                height={previewHeight}
                className="block h-full w-full"
              />
            </div>
          </div>

          {/* Web Audio API Waveform Scrubber */}
          <WaveformScrubber
            currentTime={currentTime}
            duration={activeScript.meta.duration}
            peaks={waveformPeaks}
            scenes={activeScript.scenes}
            onSeek={(t) => seekTo(t)}
          />

          {/* Playback Controls + MM:SS.ss & Frame # Readout */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-zinc-800/80 bg-[#0A0C12] px-3.5 py-2.5">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={togglePlay}
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3.5 py-1.5 text-xs font-semibold text-zinc-950 transition hover:bg-emerald-400"
              >
                {isPlaying ? (
                  <>
                    <Pause className="h-3.5 w-3.5 fill-current" /> Pause
                  </>
                ) : (
                  <>
                    <Play className="h-3.5 w-3.5 fill-current" /> Play
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={() => {
                  setIsPlaying(false);
                  seekTo(0);
                }}
                className="rounded-lg border border-zinc-800 bg-zinc-900 p-1.5 text-zinc-300 transition hover:border-zinc-700 hover:text-white"
                title="Về đầu video (00:00.00)"
              >
                <RotateCcw className="h-3.5 w-3.5" />
              </button>

              <button
                type="button"
                onClick={() => stepFrame(-1)}
                className="rounded-lg border border-zinc-800 bg-zinc-900 px-2 py-1.5 font-mono text-xs text-zinc-300 transition hover:border-zinc-700 hover:text-white"
                title="Lùi 1 frame"
              >
                <ChevronLeft className="inline h-3.5 w-3.5" />
                -1f
              </button>

              <button
                type="button"
                onClick={() => stepFrame(1)}
                className="rounded-lg border border-zinc-800 bg-zinc-900 px-2 py-1.5 font-mono text-xs text-zinc-300 transition hover:border-zinc-700 hover:text-white"
                title="Tiến 1 frame"
              >
                +1f
                <ChevronRight className="inline h-3.5 w-3.5" />
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-3 font-mono text-xs">
              <div className="rounded-md border border-zinc-800 bg-zinc-900/90 px-2.5 py-1 text-emerald-300">
                {formatTimecode(currentTime)}{' '}
                <span className="text-zinc-500">
                  / {formatTimecode(activeScript.meta.duration)}
                </span>
              </div>
              <div className="rounded-md border border-zinc-800 bg-zinc-900/90 px-2.5 py-1 text-cyan-300">
                Frame #{currentFrame}{' '}
                <span className="text-zinc-500">
                  / {totalFrames} ({fps}fps)
                </span>
              </div>
            </div>
          </div>
        </section>

        {/* RIGHT COLUMN: 3 Tabs (JSON Director | Media & Cloud Job | Tap-to-Sync) */}
        <section className="flex flex-col rounded-2xl border border-zinc-800/80 bg-[#0D1018] lg:col-span-5">
          {/* Tab Headers */}
          <div className="grid grid-cols-3 border-b border-zinc-800/80 p-1.5">
            <button
              type="button"
              onClick={() => setActiveTab('director')}
              className={`flex items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-semibold transition ${
                activeTab === 'director'
                  ? 'bg-zinc-800 text-white shadow-sm'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <Code2 className="h-3.5 w-3.5 text-emerald-400" />
              JSON Director
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('media')}
              className={`flex items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-semibold transition ${
                activeTab === 'media'
                  ? 'bg-zinc-800 text-white shadow-sm'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <Cloud className="h-3.5 w-3.5 text-cyan-400" />
              Media & Cloud Job
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('tapsync')}
              className={`flex items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-semibold transition ${
                activeTab === 'tapsync'
                  ? 'bg-zinc-800 text-white shadow-sm'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <Clock className="h-3.5 w-3.5 text-pink-400" />
              Tap-to-Sync
            </button>
          </div>

          {/* TAB 1: JSON DIRECTOR */}
          {activeTab === 'director' && (
            <div className="flex flex-1 flex-col gap-3 p-4">
              {/* Preset Quick Cards */}
              <div className="grid grid-cols-3 gap-2">
                {STUDIO_PRESETS.map((p) => {
                  const isSel = activePresetId === p.id;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => handleSelectPreset(p.id)}
                      className={`flex flex-col items-start rounded-xl border p-2.5 text-left transition ${
                        isSel
                          ? 'border-emerald-500/60 bg-emerald-500/10'
                          : 'border-zinc-800/90 bg-zinc-900/50 hover:border-zinc-700'
                      }`}
                    >
                      <span className="text-xs font-semibold text-white">{p.label}</span>
                      <span className="mt-0.5 text-[10px] text-zinc-400">{p.badge}</span>
                    </button>
                  );
                })}
              </div>

              {/* Schema Validation Status */}
              {validationErrors.length === 0 ? (
                <div className="flex items-center justify-between rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-200">
                  <span className="flex items-center gap-1.5 font-medium">
                    <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                    Schema hợp lệ ({activeScript.scenes.length} cảnh • {totalTokenCount} tokens)
                  </span>
                  <span className="font-mono text-[11px] text-emerald-300/80">
                    mode=&quot;{activeScript.meta.mode}&quot;
                  </span>
                </div>
              ) : (
                <div className="max-h-28 overflow-y-auto rounded-xl border border-rose-500/40 bg-rose-500/10 p-2.5 text-xs text-rose-200">
                  <div className="mb-1 flex items-center gap-1.5 font-semibold text-rose-300">
                    <AlertTriangle className="h-4 w-4 shrink-0" />
                    Phát hiện {validationErrors.length} lỗi Schema (vẫn giữ bản vẽ hợp lệ gần nhất):
                  </div>
                  <ul className="space-y-1 font-mono text-[11px]">
                    {validationErrors.map((err, idx) => (
                      <li key={`${err.path}-${idx}`}>
                        <span className="text-rose-300">{err.path}:</span> {err.message}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {/* JSON Editor */}
              <textarea
                value={jsonText}
                onChange={(e) => handleJsonChange(e.target.value)}
                spellCheck={false}
                className="min-h-[310px] w-full flex-1 resize-y rounded-xl border border-zinc-800 bg-[#07090E] p-3 font-mono text-xs leading-relaxed text-zinc-200 outline-none transition focus:border-emerald-500/60"
                placeholder="Dán nội dung script.json từ AI Đạo diễn vào đây..."
              />

              {/* Action Buttons */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={handleFormatJson}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-800/90 px-3 py-2 text-xs font-medium text-zinc-200 transition hover:bg-zinc-700"
                >
                  <Wand2 className="h-3.5 w-3.5 text-amber-400" />
                  Format JSON
                </button>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => copyToClipboard(jsonText, 'json')}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-800/90 px-3 py-2 text-xs font-medium text-zinc-200 transition hover:bg-zinc-700"
                  >
                    <Copy className="h-3.5 w-3.5" />
                    {copiedLabel === 'json' ? 'Đã copy!' : 'Copy'}
                  </button>
                  <button
                    type="button"
                    onClick={handleDownloadJson}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3.5 py-2 text-xs font-semibold text-zinc-950 transition hover:bg-emerald-400"
                  >
                    <Download className="h-3.5 w-3.5" />
                    Download script.json
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* TAB 2: MEDIA & CLOUD JOB */}
          {activeTab === 'media' && (
            <div className="flex flex-1 flex-col gap-4 p-4">
              <div className="space-y-2.5">
                <h2 className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
                  1. Xem thử Media trên trình duyệt (Nhẹ, không chạy FFmpeg)
                </h2>

                {/* Upload Audio */}
                <div className="flex items-center justify-between rounded-xl border border-zinc-800 bg-zinc-900/50 p-3">
                  <div className="flex items-center gap-2.5 overflow-hidden">
                    <Music className="h-4 w-4 shrink-0 text-emerald-400" />
                    <div className="truncate">
                      <p className="truncate text-xs font-medium text-zinc-200">
                        {audioName || 'Nhạc nền (audio.mp3 / .wav / .m4a)'}
                      </p>
                      <p className="text-[11px] text-zinc-500">
                        Tự động vẽ sóng âm Web Audio API & đồng bộ Play/Scrub
                      </p>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    {audioUrl && (
                      <button
                        type="button"
                        onClick={() => {
                          setIsPlaying(false);
                          setAudioUrl(null);
                          setAudioName(null);
                          setWaveformPeaks(null);
                        }}
                        className="rounded-lg border border-zinc-700 p-1.5 text-zinc-400 hover:text-rose-400"
                        title="Gỡ nhạc"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                    <label className="cursor-pointer rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-3 py-1.5 text-xs font-medium text-emerald-200 transition hover:bg-emerald-500/25">
                      Chọn nhạc
                      <input
                        type="file"
                        accept="audio/*"
                        onChange={handleAudioUpload}
                        className="hidden"
                      />
                    </label>
                  </div>
                </div>

                {/* Upload Background Video / Image */}
                <div className="flex items-center justify-between rounded-xl border border-zinc-800 bg-zinc-900/50 p-3">
                  <div className="flex items-center gap-2.5 overflow-hidden">
                    <Film className="h-4 w-4 shrink-0 text-pink-400" />
                    <div className="truncate">
                      <p className="truncate text-xs font-medium text-zinc-200">
                        {bgMediaName || 'Nền POV cho Mode Aesthetic (bg.mp4 / bg.jpg)'}
                      </p>
                      <p className="text-[11px] text-zinc-500">
                        Xem thử lớp kính bo góc & chữ nổi trên video/ảnh thật
                      </p>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    {bgMediaUrl && (
                      <button
                        type="button"
                        onClick={() => {
                          setBgMediaUrl(null);
                          setBgMediaName(null);
                          setBgMediaType(null);
                        }}
                        className="rounded-lg border border-zinc-700 p-1.5 text-zinc-400 hover:text-rose-400"
                        title="Gỡ nền"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                    <label className="cursor-pointer rounded-lg border border-pink-500/40 bg-pink-500/15 px-3 py-1.5 text-xs font-medium text-pink-200 transition hover:bg-pink-500/25">
                      Chọn nền
                      <input
                        type="file"
                        accept="video/*,image/*"
                        onChange={handleBgUpload}
                        className="hidden"
                      />
                    </label>
                  </div>
                </div>
              </div>

              {/* GitHub Actions Cloud Render Instructions */}
              <div className="flex flex-1 flex-col justify-between rounded-xl border border-cyan-500/25 bg-[#080C14] p-3.5">
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between">
                    <h3 className="flex items-center gap-1.5 text-xs font-semibold text-cyan-300">
                      <Cloud className="h-4 w-4" />
                      2. Quy trình Render MP4 trên GitHub Actions VM (0% tải máy local)
                    </h3>
                  </div>

                  <p className="text-xs leading-relaxed text-zinc-300">
                    Đặt file kịch bản và media vào thư mục{' '}
                    <code className="rounded bg-zinc-800 px-1.5 py-0.5 text-cyan-300">
                      render-jobs/&lt;job_name&gt;/
                    </code>{' '}
                    theo cấu trúc:
                  </p>

                  <pre className="overflow-x-auto rounded-lg border border-zinc-800 bg-[#05070C] p-2.5 font-mono text-[11px] leading-relaxed text-zinc-300">
{`render-jobs/my-lyric-job/
 ├── script.json   # Tải từ tab JSON Director
 ├── audio.mp3     # (Tùy chọn) Tự mux AAC 192kbps
 └── bg.mp4        # (Tùy chọn, mode aesthetic) Tự phủ RGBA + vignette`}
                  </pre>

                  <ol className="list-inside list-decimal space-y-1 text-xs text-zinc-400">
                    <li>
                      Commit & push thư mục job lên GitHub (không cần tạo Secret/API Key).
                    </li>
                    <li>
                      Mở tab <strong className="text-zinc-200">Actions → Render Kinetic Lyric Video</strong> → bấm{' '}
                      <strong className="text-zinc-200">Run workflow</strong>.
                    </li>
                    <li>
                      Nhập <code className="text-emerald-300">job_name</code>, chọn độ phân giải, FPS (30/60), số chunk (1/2/4) rồi tải{' '}
                      <code className="text-emerald-300">output_&lt;job_name&gt;.mp4</code> ở mục Artifacts.
                    </li>
                  </ol>
                </div>

                <button
                  type="button"
                  onClick={() =>
                    copyToClipboard(
                      'git add render-jobs/\ngit commit -m "chore: add lyric render job"\ngit push',
                      'gitcmd'
                    )
                  }
                  className="mt-3 inline-flex items-center justify-center gap-1.5 rounded-lg border border-cyan-500/35 bg-cyan-500/10 py-2 text-xs font-medium text-cyan-200 transition hover:bg-cyan-500/20"
                >
                  <Copy className="h-3.5 w-3.5" />
                  {copiedLabel === 'gitcmd'
                    ? 'Đã copy lệnh Git Push!'
                    : 'Copy lệnh Git Push lên Cloud'}
                </button>
              </div>
            </div>
          )}

          {/* TAB 3: TAP-TO-SYNC */}
          {activeTab === 'tapsync' && (
            <div className="flex flex-1 flex-col gap-3 p-4">
              <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-3 text-xs text-zinc-300">
                Bấm <strong className="text-white">Play</strong> (hoặc phím{' '}
                <kbd className="rounded border border-zinc-700 bg-zinc-800 px-1.5 py-0.5 font-mono text-[11px] text-pink-300">
                  Space
                </kbd>
                ) rồi gõ{' '}
                <kbd className="rounded border border-zinc-700 bg-zinc-800 px-1.5 py-0.5 font-mono text-[11px] text-pink-300">
                  Space
                </kbd>{' '}
                theo từng câu hát để ghi mảng timestamp chính xác tới{' '}
                <code className="text-emerald-300">0.01s</code>.
              </div>

              {/* Big Interactive Tap Pad */}
              <button
                type="button"
                onClick={() => {
                  if (!isPlaying) {
                    setIsPlaying(true);
                  } else {
                    recordTap();
                  }
                }}
                className="flex h-24 flex-col items-center justify-center rounded-2xl border-2 border-dashed border-pink-500/45 bg-gradient-to-br from-pink-500/15 via-purple-500/10 to-cyan-500/10 transition active:scale-[0.99] hover:border-pink-400"
              >
                <span className="text-sm font-bold tracking-wide text-white">
                  {isPlaying
                    ? 'CHẠM HOẶC NHẤN [SPACE] ĐỂ GHI NHỊP'
                    : 'NHẤN ĐỂ PHÁT NHẠC & BẮT ĐẦU GÕ NHỊP'}
                </span>
                <span className="mt-1 font-mono text-xs text-pink-300">
                  Hiện tại: {currentTime.toFixed(2)}s ({formatTimecode(currentTime)})
                </span>
              </button>

              {/* Recorded Timestamps List */}
              <div className="flex-1 overflow-y-auto rounded-xl border border-zinc-800 bg-[#07090E] p-2.5">
                {taps.length === 0 ? (
                  <div className="flex h-44 items-center justify-center text-xs text-zinc-500">
                    Chưa có mốc thời gian nào. Hãy phát nhạc và nhấn Space!
                  </div>
                ) : (
                  <div className="space-y-1 font-mono text-xs">
                    {taps.map((stamp, idx) => {
                      const delta = idx > 0 ? (stamp - taps[idx - 1]).toFixed(2) : null;
                      return (
                        <div
                          key={`${idx}-${stamp}`}
                          onClick={() => seekTo(stamp)}
                          className="flex cursor-pointer items-center justify-between rounded-lg border border-zinc-800/70 bg-zinc-900/60 px-2.5 py-1.5 transition hover:border-zinc-700"
                        >
                          <span className="text-zinc-400">
                            #{String(idx + 1).padStart(2, '0')}
                          </span>
                          <span className="font-semibold text-emerald-300">
                            {stamp.toFixed(2)}s
                          </span>
                          <span className="text-zinc-400">{formatTimecode(stamp)}</span>
                          <span className="text-[11px] text-cyan-400">
                            {delta ? `+${delta}s` : 'START'}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Controls: Undo, Clear, Copy Timestamps */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={taps.length === 0}
                    onClick={() => setTaps((prev) => prev.slice(0, -1))}
                    className="inline-flex items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-2 text-xs text-zinc-300 transition hover:border-zinc-700 disabled:opacity-40"
                  >
                    <Undo2 className="h-3.5 w-3.5" /> Undo
                  </button>
                  <button
                    type="button"
                    disabled={taps.length === 0}
                    onClick={() => setTaps([])}
                    className="inline-flex items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-2 text-xs text-zinc-300 transition hover:border-rose-500/40 hover:text-rose-300 disabled:opacity-40"
                  >
                    <Trash2 className="h-3.5 w-3.5" /> Xóa hết
                  </button>
                </div>

                <button
                  type="button"
                  disabled={taps.length === 0}
                  onClick={() =>
                    copyToClipboard(JSON.stringify(taps), 'taps')
                  }
                  className="inline-flex items-center gap-1.5 rounded-lg bg-pink-500 px-3.5 py-2 text-xs font-semibold text-zinc-950 transition hover:bg-pink-400 disabled:opacity-40"
                >
                  <Copy className="h-3.5 w-3.5" />
                  {copiedLabel === 'taps'
                    ? 'Đã copy mảng Timestamps!'
                    : `Copy Timestamps (${taps.length})`}
                </button>
              </div>
            </div>
          )}
        </section>
      </main>
    </div>
  );
};

export default App;
