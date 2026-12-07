import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Cloud,
  Code2,
  Copy,
  Download,
  FileUp,
  KeyRound,
  Loader2,
  Pause,
  Play,
  Rocket,
  RotateCcw,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Undo2,
  Upload,
  Wand2,
} from 'lucide-react';
import { KineticRenderer } from './engine/renderer';
import { preloadAllFonts } from './engine/fonts';
import { clamp } from './engine/prng';
import { STUDIO_PRESETS } from './presets';
import {
  parseAndValidateScriptJson,
  type BackgroundConfig,
  type BeatBlurConfig,
  type Cinema3DConfig,
  type FilmScanWaveConfig,
  type OverlayScript,
  type RenderMode,
  type SchemaValidationError,
} from './types/overlay';
import {
  CLOUD_RESOLUTIONS,
  CloudRenderPanel,
} from './components/CloudRenderPanel';
import { WaveformScrubber } from './components/WaveformScrubber';
import { formatElapsed, useCloudRender } from './hooks/useCloudRender';
import {
  applyBackgroundTweak,
  applyBeatBlurTweak,
  applyCinema3DTweak,
  applyFilmScanWaveTweak,
  clearStoredDraft,
  getResolvedBeatBlur,
  getResolvedCinema3D,
  getResolvedFilmScanWave,
  isGlobalWordByWordEnabled,
  loadStoredDraft,
  saveStoredDraft,
  shiftScriptTiming,
  toggleGlobalWordByWord,
} from './utils/scriptTools';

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

const TIME_SHIFTS = [
  { label: '−0.5s', delta: -0.5 },
  { label: '−0.1s', delta: -0.1 },
  { label: '+0.1s', delta: 0.1 },
  { label: '+0.5s', delta: 0.5 },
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

function formatClockTime(ts: number): string {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(
    2,
    '0'
  )}:${String(d.getSeconds()).padStart(2, '0')}`;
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

function loadInitialStudioState() {
  const fallbackPreset = STUDIO_PRESETS[0];
  const draft = loadStoredDraft();
  if (draft) {
    const parsed = parseAndValidateScriptJson(draft.jsonText);
    if (parsed.valid) {
      const matchedPreset =
        STUDIO_PRESETS.find((p) => p.id === draft.presetId)?.id ?? fallbackPreset.id;
      return {
        presetId: matchedPreset,
        jsonText: draft.jsonText,
        script: parsed.script,
        errors: [] as SchemaValidationError[],
        savedAt: draft.savedAt,
        restoredFromDraft: true,
      };
    }
  }
  return {
    presetId: fallbackPreset.id,
    jsonText: JSON.stringify(fallbackPreset.script, null, 2),
    script: fallbackPreset.script,
    errors: [] as SchemaValidationError[],
    savedAt: null as number | null,
    restoredFromDraft: false,
  };
}

export const App: React.FC = () => {
  const [initialState] = useState(loadInitialStudioState);

  const [activePresetId, setActivePresetId] = useState<string>(initialState.presetId);
  const [activeTab, setActiveTab] = useState<RightTab>('director');

  const [jsonText, setJsonText] = useState<string>(initialState.jsonText);
  const [activeScript, setActiveScript] = useState<OverlayScript>(initialState.script);
  const [validationErrors, setValidationErrors] = useState<SchemaValidationError[]>(
    initialState.errors
  );
  const [lastSavedAt, setLastSavedAt] = useState<number | null>(initialState.savedAt);

  const [previewWidth, setPreviewWidth] = useState<number>(initialState.script.meta.width);
  const [previewHeight, setPreviewHeight] = useState<number>(initialState.script.meta.height);

  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [currentTime, setCurrentTime] = useState<number>(0);
  const [fontsReady, setFontsReady] = useState<boolean>(false);

  // Local media preview & cloud upload File state
  const [audioFile, setAudioFile] = useState<File | null>(null);
  const [audioName, setAudioName] = useState<string | null>(null);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [waveformPeaks, setWaveformPeaks] = useState<number[] | null>(null);

  const [bgFile, setBgFile] = useState<File | null>(null);
  const [bgMediaName, setBgMediaName] = useState<string | null>(null);
  const [bgMediaType, setBgMediaType] = useState<'video' | 'image' | null>(null);
  const [bgMediaUrl, setBgMediaUrl] = useState<string | null>(null);

  // Tap-to-sync, drag-drop & toast feedback state
  const [taps, setTaps] = useState<number[]>([]);
  const [copiedLabel, setCopiedLabel] = useState<string | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const [isDragOver, setIsDragOver] = useState<boolean>(false);
  const dragDepthRef = useRef<number>(0);
  const toastTimerRef = useRef<number | null>(null);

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

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToastMsg(null);
      toastTimerRef.current = null;
    }, 2800);
  }, []);

  const currentResValue = useMemo(() => {
    const matched = CLOUD_RESOLUTIONS.find(
      (r) => r.width === previewWidth && r.height === previewHeight
    );
    return matched ? matched.value : '1024x576';
  }, [previewWidth, previewHeight]);

  // Shared Cloud Render Controller (syncs Header CTA + Media & Cloud Job tab + Render History)
  const cloud = useCloudRender({
    activeScript,
    hasSchemaErrors: validationErrors.length > 0,
    resolution: currentResValue,
    audioFile,
    bgFile,
  });

  // Auto-save draft to localStorage (debounced 400ms)
  useEffect(() => {
    const timer = window.setTimeout(() => {
      const savedAt = saveStoredDraft(activePresetId, jsonText);
      setLastSavedAt(savedAt);
    }, 400);
    return () => window.clearTimeout(timer);
  }, [activePresetId, jsonText]);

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
      const fpsVal = Math.max(1, activeScript.meta.fps || 30);
      const currFrame = Math.round(currentTime * fpsVal);
      const nextFrame = clamp(
        currFrame + deltaFrames,
        0,
        Math.ceil(activeScript.meta.duration * fpsVal)
      );
      seekTo(nextFrame / fpsVal);
    },
    [activeScript.meta.fps, activeScript.meta.duration, currentTime, seekTo]
  );

  const stepSeconds = useCallback(
    (deltaSec: number) => {
      setIsPlaying(false);
      seekTo(currentTime + deltaSec);
    },
    [currentTime, seekTo]
  );

  // Apply valid script mutation & sync JSON editor cleanly
  const commitScriptUpdate = useCallback((nextScript: OverlayScript) => {
    setActiveScript(nextScript);
    setJsonText(JSON.stringify(nextScript, null, 2));
    setValidationErrors([]);
  }, []);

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

  // Load JSON file (via Import button or Drag & Drop)
  const loadJsonFile = useCallback(
    async (file: File) => {
      try {
        const text = await file.text();
        setJsonText(text);
        const result = parseAndValidateScriptJson(text);
        setActiveTab('director');
        if (result.valid) {
          setValidationErrors([]);
          setActiveScript(result.script);
          setPreviewWidth(result.script.meta.width);
          setPreviewHeight(result.script.meta.height);
          setIsPlaying(false);
          seekTo(0);
          showToast(`Đã nạp ${file.name} (${result.script.scenes.length} cảnh • ${result.script.meta.mode})`);
        } else {
          setValidationErrors(result.errors);
          showToast(`Đã mở ${file.name} nhưng có ${result.errors.length} lỗi schema.`);
        }
      } catch {
        showToast(`Không đọc được file JSON "${file.name}".`);
      }
    },
    [seekTo, showToast]
  );

  const loadAudioFile = useCallback(
    async (file: File) => {
      setIsPlaying(false);
      const nextUrl = URL.createObjectURL(file);
      setAudioFile(file);
      setAudioUrl(nextUrl);
      setAudioName(file.name);
      showToast(`Đã nạp nhạc: ${file.name}`);
      try {
        const peaks = await extractWaveformPeaks(file);
        setWaveformPeaks(peaks);
      } catch {
        setWaveformPeaks(null);
      }
    },
    [showToast]
  );

  const loadBgFile = useCallback(
    (file: File) => {
      const nextUrl = URL.createObjectURL(file);
      const ext = file.name.split('.').pop()?.toLowerCase() || '';
      const isVid = file.type.startsWith('video/') || ['mp4', 'mov', 'webm'].includes(ext);
      setBgFile(file);
      setBgMediaName(file.name);
      setBgMediaType(isVid ? 'video' : 'image');
      setBgMediaUrl(nextUrl);
      showToast(`Đã nạp nền ${isVid ? 'video' : 'ảnh'}: ${file.name}`);
    },
    [showToast]
  );

  const handleSelectPreset = (presetId: string, resetNotice = false) => {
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
    if (resetNotice) {
      clearStoredDraft();
      showToast(`Đã khôi phục Preset gốc: ${found.label}`);
    }
  };

  const handleApplyResolutionToJson = (w: number, h: number) => {
    setPreviewWidth(w);
    setPreviewHeight(h);
    const res = parseAndValidateScriptJson(jsonText);
    if (res.valid) {
      commitScriptUpdate({
        ...res.script,
        meta: {
          ...res.script.meta,
          width: w,
          height: h,
        },
      });
    }
  };

  const handleGlobalTimeShift = (deltaSec: number) => {
    const shifted = shiftScriptTiming(activeScript, deltaSec);
    commitScriptUpdate(shifted);
    const sign = deltaSec > 0 ? `+${deltaSec}` : `${deltaSec}`;
    showToast(`Đã dịch toàn bộ timeline ${sign}s`);
  };

  const handleQuickTweak = <K extends keyof BackgroundConfig>(
    key: K,
    value: BackgroundConfig[K]
  ) => {
    const updated = applyBackgroundTweak(activeScript, key, value);
    commitScriptUpdate(updated);
  };

  const handleCinema3DTweak = (patch: Partial<Cinema3DConfig>) => {
    const updated = applyCinema3DTweak(activeScript, patch);
    commitScriptUpdate(updated);
  };

  const handleFilmScanWaveTweak = (patch: Partial<FilmScanWaveConfig>) => {
    const updated = applyFilmScanWaveTweak(activeScript, patch);
    commitScriptUpdate(updated);
  };

  const handleBeatBlurTweak = (patch: Partial<BeatBlurConfig>) => {
    const updated = applyBeatBlurTweak(activeScript, patch);
    commitScriptUpdate(updated);
  };

  const handleToggleGlobalWordByWord = () => {
    const nextEnabled = !isGlobalWordByWordEnabled(activeScript);
    const updated = toggleGlobalWordByWord(activeScript, nextEnabled);
    commitScriptUpdate(updated);
    showToast(
      nextEnabled
        ? 'Đã bật Word-by-Word cho toàn bài (không giật bố cục)'
        : 'Đã tắt Word-by-Word toàn bài'
    );
  };

  const handleFormatJson = () => {
    try {
      const parsed = JSON.parse(jsonText);
      setJsonText(JSON.stringify(parsed, null, 2));
      showToast('Đã format đẹp script.json');
    } catch {
      // Syntax error already shown in validator banner
    }
  };

  const handleImportJsonInput = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      void loadJsonFile(file);
    }
    e.target.value = '';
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

  const handleAudioUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) void loadAudioFile(file);
    e.target.value = '';
  };

  const handleClearAudio = () => {
    setIsPlaying(false);
    setAudioFile(null);
    setAudioUrl(null);
    setAudioName(null);
    setWaveformPeaks(null);
  };

  const handleBgUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) loadBgFile(file);
    e.target.value = '';
  };

  const handleClearBg = () => {
    setBgFile(null);
    setBgMediaUrl(null);
    setBgMediaName(null);
    setBgMediaType(null);
  };

  // Snapshot current canvas frame as PNG
  const handleSnapshotPng = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    if (rendererRef.current) {
      rendererRef.current.renderAtTime(currentTime);
    }
    const fpsVal = Math.max(1, activeScript.meta.fps || 30);
    const frameNum = Math.round(currentTime * fpsVal);
    const dataUrl = canvas.toDataURL('image/png');
    const a = document.createElement('a');
    a.href = dataUrl;
    a.download = `snapshot_${activeScript.meta.mode}_f${frameNum}.png`;
    a.click();
    showToast(`Đã chụp khung hình Frame #${frameNum} (.png)`);
  };

  // Smart full-studio Drag & Drop handlers
  const handleDragEnter = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    if (!e.dataTransfer.types.includes('Files')) return;
    dragDepthRef.current += 1;
    setIsDragOver(true);
  };

  const handleDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    if (e.dataTransfer.types.includes('Files')) {
      e.dataTransfer.dropEffect = 'copy';
    }
  };

  const handleDragLeave = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setIsDragOver(false);
    }
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    dragDepthRef.current = 0;
    setIsDragOver(false);

    const files = Array.from(e.dataTransfer.files || []);
    if (files.length === 0) return;

    for (const file of files) {
      const ext = file.name.split('.').pop()?.toLowerCase() || '';
      if (ext === 'json' || file.type === 'application/json') {
        void loadJsonFile(file);
      } else if (
        ['mp3', 'wav', 'm4a', 'ogg', 'aac'].includes(ext) ||
        file.type.startsWith('audio/')
      ) {
        void loadAudioFile(file);
      } else if (
        ['mp4', 'mov', 'webm', 'jpg', 'jpeg', 'png', 'webp'].includes(ext) ||
        file.type.startsWith('video/') ||
        file.type.startsWith('image/')
      ) {
        loadBgFile(file);
      } else {
        showToast(`Định dạng "${file.name}" chưa được hỗ trợ.`);
      }
    }
  };

  // Header CTA click behavior
  const handleHeaderCloudCta = () => {
    if (cloud.phase === 'completed' && cloud.runState?.artifactId) {
      void cloud.downloadArtifactMp4(
        cloud.runState.artifactId,
        cloud.runState.jobName,
        cloud.runState.artifactName
      );
      return;
    }

    if (cloud.isRunning) {
      setActiveTab('media');
      return;
    }

    if (cloud.health.checked && cloud.health.reachable && !cloud.health.configured) {
      cloud.setShowPatGuide(true);
      setActiveTab('media');
      return;
    }

    if (activeTab === 'media' && cloud.health.configured && validationErrors.length === 0) {
      void cloud.startCloudRender();
    } else {
      setActiveTab('media');
    }
  };

  // Tap-to-Sync recording (accurate to 0.01s)
  const recordTap = useCallback(() => {
    const stamp = Number(currentTime.toFixed(2));
    setTaps((prev) => [...prev, stamp]);
  }, [currentTime]);

  // Global keyboard shortcuts (Space, ArrowLeft/Right, Shift+ArrowLeft/Right)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      if (
        tag === 'TEXTAREA' ||
        tag === 'INPUT' ||
        tag === 'SELECT' ||
        target?.isContentEditable
      ) {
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
      } else if (e.code === 'ArrowLeft') {
        e.preventDefault();
        if (e.shiftKey) {
          stepSeconds(-1);
        } else {
          stepFrame(-1);
        }
      } else if (e.code === 'ArrowRight') {
        e.preventDefault();
        if (e.shiftKey) {
          stepSeconds(1);
        } else {
          stepFrame(1);
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeTab, isPlaying, recordTap, stepFrame, stepSeconds, togglePlay]);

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
  const bgCfg = activeScript.meta.background;
  const cinema3dCfg = getResolvedCinema3D(activeScript);
  const filmWaveCfg = getResolvedFilmScanWave(activeScript);
  const beatBlurCfg = getResolvedBeatBlur(activeScript);
  const globalWordByWordOn = useMemo(
    () => isGlobalWordByWordEnabled(activeScript),
    [activeScript]
  );

  return (
    <div
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      className="relative flex min-h-screen flex-col bg-[#090A0F] text-zinc-100"
    >
      {/* Full-Studio Smart Drag & Drop Overlay */}
      {isDragOver && (
        <div className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center bg-[#060911]/85 backdrop-blur-sm">
          <div className="flex max-w-md flex-col items-center gap-3 rounded-2xl border-2 border-dashed border-emerald-400/70 bg-zinc-900/90 px-8 py-7 text-center shadow-2xl">
            <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-emerald-500/20 text-emerald-300">
              <Upload className="h-6 w-6" />
            </div>
            <p className="text-base font-bold text-white">
              Thả file trực tiếp vào Kinetic Lyric Studio
            </p>
            <div className="flex flex-wrap justify-center gap-1.5 text-[11px] font-medium">
              <span className="rounded-md border border-emerald-500/40 bg-emerald-500/10 px-2 py-0.5 text-emerald-200">
                .json → JSON Director
              </span>
              <span className="rounded-md border border-cyan-500/40 bg-cyan-500/10 px-2 py-0.5 text-cyan-200">
                .mp3 / .wav / .m4a → Nhạc nền
              </span>
              <span className="rounded-md border border-pink-500/40 bg-pink-500/10 px-2 py-0.5 text-pink-200">
                .mp4 / .jpg / .png → Nền Aesthetic
              </span>
            </div>
          </div>
        </div>
      )}

      {/* Floating Toast Notification */}
      {toastMsg && (
        <div className="pointer-events-none fixed bottom-5 left-1/2 z-40 -translate-x-1/2 rounded-xl border border-emerald-500/40 bg-zinc-900/95 px-4 py-2 text-xs font-medium text-emerald-200 shadow-2xl backdrop-blur">
          {toastMsg}
        </div>
      )}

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

      {/* Top Studio Header with Prominent Render Cloud VM CTA & Live Progress */}
      <header className="sticky top-0 z-30 flex flex-wrap items-center justify-between gap-3 border-b border-zinc-800/80 bg-[#0C0E15]/95 px-5 py-2.5 backdrop-blur">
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
            <p className="max-w-[320px] truncate text-xs text-zinc-400">
              {activeScript.meta.title}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Quick Preset Pills */}
          <div className="hidden items-center gap-1.5 md:flex">
            {STUDIO_PRESETS.map((preset) => {
              const selected = activePresetId === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => handleSelectPreset(preset.id)}
                  className={`rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
                    selected
                      ? 'border-emerald-500/60 bg-emerald-500/15 text-emerald-200'
                      : 'border-zinc-800 bg-zinc-900/70 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200'
                  }`}
                >
                  {preset.label}
                </button>
              );
            })}
          </div>

          {/* GitHub Cloud VM Connection Health Pill */}
          {cloud.health.checked && (
            cloud.health.configured ? (
              <span
                className="hidden items-center gap-1.5 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1.5 text-[11px] font-medium text-emerald-300 xl:inline-flex"
                title={`Kết nối GitHub Repo: ${cloud.health.repo}`}
              >
                <span className="h-2 w-2 rounded-full bg-emerald-400 shadow-[0_0_8px_#34d399]" />
                Cloud VM sẵn sàng
              </span>
            ) : (
              <button
                type="button"
                onClick={() => {
                  cloud.setShowPatGuide(true);
                  setActiveTab('media');
                }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/10 px-2.5 py-1.5 text-[11px] font-medium text-amber-200 transition hover:bg-amber-500/20"
                title="Cấu hình biến GH_PAT trên Vercel để kích hoạt Cloud VM"
              >
                <KeyRound className="h-3.5 w-3.5 text-amber-400" />
                {cloud.health.reachable ? 'Gắn GH_PAT' : 'Cấu hình VM'}
              </button>
            )
          )}

          {/* Always-Visible Prominent Header Render Cloud VM CTA / Live Progress Pill */}
          {cloud.isRunning ? (
            <button
              type="button"
              onClick={() => setActiveTab('media')}
              className="relative inline-flex items-center gap-2 overflow-hidden rounded-xl border border-cyan-400/50 bg-cyan-500/15 px-3.5 py-1.5 text-xs font-semibold text-cyan-100 shadow-lg shadow-cyan-500/10 transition hover:bg-cyan-500/25"
            >
              <Loader2 className="h-3.5 w-3.5 animate-spin text-cyan-300" />
              <span>
                {cloud.phase === 'uploading'
                  ? 'Đang đẩy Job...'
                  : cloud.phase === 'queued'
                    ? 'Đang xếp hàng'
                    : 'Đang render VM...'}
              </span>
              <span className="rounded bg-black/35 px-1.5 py-0.5 font-mono text-[10px] text-cyan-200">
                {formatElapsed(cloud.elapsedSec)}
              </span>
              <span
                className="absolute bottom-0 left-0 h-0.5 bg-gradient-to-r from-emerald-400 via-cyan-300 to-emerald-400 transition-all"
                style={{
                  width:
                    cloud.phase === 'uploading'
                      ? '20%'
                      : cloud.phase === 'queued'
                        ? '45%'
                        : '80%',
                }}
              />
            </button>
          ) : cloud.phase === 'completed' && cloud.runState?.artifactId ? (
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={cloud.downloadingArtifactId !== null}
                onClick={handleHeaderCloudCta}
                className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-emerald-400 to-teal-400 px-3.5 py-1.5 text-xs font-bold text-zinc-950 shadow-lg shadow-emerald-500/25 transition hover:from-emerald-300 hover:to-teal-300 disabled:opacity-60"
              >
                {cloud.downloadingArtifactId === cloud.runState.artifactId ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Download className="h-3.5 w-3.5" />
                )}
                Sẵn sàng tải MP4
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('media')}
                className="rounded-lg border border-zinc-700 bg-zinc-900 p-1.5 text-zinc-300 transition hover:border-zinc-600 hover:text-white"
                title="Mở bảng Cloud Render"
              >
                <Cloud className="h-3.5 w-3.5 text-cyan-400" />
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={handleHeaderCloudCta}
              className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-emerald-500 via-teal-400 to-cyan-400 px-3.5 py-1.5 text-xs font-bold text-zinc-950 shadow-lg shadow-emerald-500/20 transition hover:brightness-110"
            >
              <span
                className={`h-2 w-2 rounded-full ${
                  cloud.health.configured
                    ? 'bg-zinc-950 ring-2 ring-emerald-950/30'
                    : 'bg-amber-950/80'
                }`}
              />
              <Rocket className="h-3.5 w-3.5" />
              Render Cloud VM
            </button>
          )}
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

          {/* Playback Controls + Snapshot PNG + MM:SS.ss & Frame # Readout */}
          <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-zinc-800/80 bg-[#0A0C12] px-3.5 py-2.5">
            <div className="flex flex-wrap items-center gap-1.5">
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
                title="Lùi 1 frame (←)"
              >
                <ChevronLeft className="inline h-3.5 w-3.5" />
                -1f
              </button>

              <button
                type="button"
                onClick={() => stepFrame(1)}
                className="rounded-lg border border-zinc-800 bg-zinc-900 px-2 py-1.5 font-mono text-xs text-zinc-300 transition hover:border-zinc-700 hover:text-white"
                title="Tiến 1 frame (→)"
              >
                +1f
                <ChevronRight className="inline h-3.5 w-3.5" />
              </button>

              <button
                type="button"
                onClick={handleSnapshotPng}
                className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 text-xs font-medium text-zinc-200 transition hover:border-cyan-500/50 hover:text-cyan-200"
                title="Chụp khung hình hiện tại thành file PNG"
              >
                <Camera className="h-3.5 w-3.5 text-cyan-400" />
                Snapshot PNG
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2 font-mono text-xs">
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

          {/* Subtle Keyboard Shortcuts & Drag-Drop Hint */}
          <div className="flex flex-wrap items-center justify-between gap-2 px-1 text-[11px] text-zinc-500">
            <span>
              Phím tắt: <kbd className="rounded bg-zinc-800/90 px-1.5 py-0.5 font-mono text-[10px] text-zinc-300">Space</kbd> Play/Pause •{' '}
              <kbd className="rounded bg-zinc-800/90 px-1.5 py-0.5 font-mono text-[10px] text-zinc-300">←/→</kbd> ±1f •{' '}
              <kbd className="rounded bg-zinc-800/90 px-1.5 py-0.5 font-mono text-[10px] text-zinc-300">Shift+←/→</kbd> ±1s
            </span>
            <span>Kéo thả .json / .mp3 / .mp4 / .jpg vào bất kỳ đâu</span>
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
              className={`relative flex items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-semibold transition ${
                activeTab === 'media'
                  ? 'bg-zinc-800 text-white shadow-sm'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <Cloud className="h-3.5 w-3.5 text-cyan-400" />
              Media & Cloud Job
              {cloud.isRunning && (
                <span className="h-2 w-2 animate-pulse rounded-full bg-cyan-400" />
              )}
              {cloud.phase === 'completed' && cloud.runState?.artifactId && (
                <span className="h-2 w-2 rounded-full bg-emerald-400" />
              )}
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
            <div className="flex flex-1 flex-col gap-2.5 p-4">
              {/* Preset Quick Cards + Reset to Original Preset */}
              <div className="grid grid-cols-3 gap-2">
                {STUDIO_PRESETS.map((p) => {
                  const isSel = activePresetId === p.id;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => handleSelectPreset(p.id)}
                      className={`flex flex-col items-start rounded-xl border p-2 text-left transition ${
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

              {/* Quick Tweaks Bar (synced directly back to JSON) */}
              <div className="space-y-2.5 rounded-xl border border-zinc-800/90 bg-[#0A0D14] p-2.5">
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <span className="flex items-center gap-1 text-[11px] font-semibold text-zinc-300">
                    <SlidersHorizontal className="h-3 w-3 text-cyan-400" />
                    Quick Tweaks (đồng bộ JSON)
                  </span>
                </div>

                {/* 6 Instant Toggles */}
                <div className="flex flex-wrap gap-1.5">
                  {(
                    [
                      { key: 'glassFrame', label: 'Khung kính' },
                      { key: 'sparkles', label: 'Sao 4 cánh' },
                      { key: 'raindrops', label: 'Giọt mưa' },
                      { key: 'vignette', label: 'Vignette' },
                    ] as const
                  ).map(({ key, label }) => {
                    const on = Boolean(bgCfg[key]);
                    return (
                      <button
                        key={key}
                        type="button"
                        onClick={() => handleQuickTweak(key, !on)}
                        className={`rounded-md border px-2 py-1 text-[10px] font-medium transition ${
                          on
                            ? 'border-emerald-500/60 bg-emerald-500/15 text-emerald-200'
                            : 'border-zinc-800 bg-zinc-900 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200'
                        }`}
                      >
                        {label}
                      </button>
                    );
                  })}

                  <button
                    type="button"
                    onClick={handleToggleGlobalWordByWord}
                    className={`rounded-md border px-2 py-1 text-[10px] font-medium transition ${
                      globalWordByWordOn
                        ? 'border-cyan-400/70 bg-cyan-500/15 text-cyan-200'
                        : 'border-zinc-800 bg-zinc-900 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200'
                    }`}
                  >
                    Word-by-Word toàn bài
                  </button>

                  <button
                    type="button"
                    onClick={() =>
                      handleCinema3DTweak({ enabled: !cinema3dCfg.enabled })
                    }
                    className={`rounded-md border px-2 py-1 text-[10px] font-medium transition ${
                      cinema3dCfg.enabled
                        ? 'border-pink-400/70 bg-pink-500/15 text-pink-200'
                        : 'border-zinc-800 bg-zinc-900 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200'
                    }`}
                  >
                    Sóng phim 3D
                  </button>

                  <button
                    type="button"
                    onClick={() =>
                      handleFilmScanWaveTweak({ enabled: !filmWaveCfg.enabled })
                    }
                    className={`rounded-md border px-2 py-1 text-[10px] font-medium transition ${
                      filmWaveCfg.enabled
                        ? 'border-violet-400/70 bg-violet-500/15 text-violet-200'
                        : 'border-zinc-800 bg-zinc-900 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200'
                    }`}
                  >
                    Sóng quét ngang (filmScanWave)
                  </button>

                  <button
                    type="button"
                    onClick={() =>
                      handleBeatBlurTweak({ enabled: !beatBlurCfg.enabled })
                    }
                    className={`rounded-md border px-2 py-1 text-[10px] font-medium transition ${
                      beatBlurCfg.enabled
                        ? 'border-amber-400/70 bg-amber-500/15 text-amber-200'
                        : 'border-zinc-800 bg-zinc-900 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200'
                    }`}
                  >
                    Beat Blur
                  </button>
                </div>

                {/* Sliders Row 1: Stars */}
                <div className="grid grid-cols-2 gap-3 pt-0.5">
                  <label className="flex flex-col gap-1 text-[10px] text-zinc-400">
                    <div className="flex justify-between font-mono">
                      <span>Mật độ sao</span>
                      <span className="text-zinc-200">{bgCfg.starCount}</span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={250}
                      step={1}
                      value={bgCfg.starCount}
                      onChange={(e) => handleQuickTweak('starCount', Number(e.target.value))}
                      className="h-1.5 w-full cursor-pointer accent-emerald-400"
                    />
                  </label>

                  <label className="flex flex-col gap-1 text-[10px] text-zinc-400">
                    <div className="flex justify-between font-mono">
                      <span>Tốc độ trôi sao</span>
                      <span className="text-zinc-200">{bgCfg.starSpeedY} px/s</span>
                    </div>
                    <input
                      type="range"
                      min={-40}
                      max={40}
                      step={0.5}
                      value={bgCfg.starSpeedY}
                      onChange={(e) => handleQuickTweak('starSpeedY', Number(e.target.value))}
                      className="h-1.5 w-full cursor-pointer accent-cyan-400"
                    />
                  </label>
                </div>

                {/* Sliders Row 2: Cinema 3D Wave, Parallax Depth, Film Grain */}
                <div className="grid grid-cols-3 gap-2.5 border-t border-zinc-800/70 pt-2">
                  <label className="flex flex-col gap-1 text-[10px] text-zinc-400">
                    <div className="flex justify-between font-mono">
                      <span>Sóng 3D</span>
                      <span className="text-pink-200">
                        {cinema3dCfg.intensity.toFixed(2)}
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={1.5}
                      step={0.05}
                      value={cinema3dCfg.intensity}
                      onChange={(e) =>
                        handleCinema3DTweak({ intensity: Number(e.target.value) })
                      }
                      className="h-1.5 w-full cursor-pointer accent-pink-400"
                    />
                  </label>

                  <label className="flex flex-col gap-1 text-[10px] text-zinc-400">
                    <div className="flex justify-between font-mono">
                      <span>Parallax</span>
                      <span className="text-cyan-200">
                        {cinema3dCfg.parallaxDepth.toFixed(2)}
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={1.5}
                      step={0.05}
                      value={cinema3dCfg.parallaxDepth}
                      onChange={(e) =>
                        handleCinema3DTweak({ parallaxDepth: Number(e.target.value) })
                      }
                      className="h-1.5 w-full cursor-pointer accent-cyan-400"
                    />
                  </label>

                  <label className="flex flex-col gap-1 text-[10px] text-zinc-400">
                    <div className="flex justify-between font-mono">
                      <span>Film Grain</span>
                      <span className="text-amber-200">
                        {Math.round(cinema3dCfg.filmGrain * 100)}%
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={1}
                      step={0.02}
                      value={cinema3dCfg.filmGrain}
                      onChange={(e) =>
                        handleCinema3DTweak({ filmGrain: Number(e.target.value) })
                      }
                      className="h-1.5 w-full cursor-pointer accent-amber-400"
                    />
                  </label>
                </div>

                {/* Contextual Sliders for Rolling Scanline Wave (filmScanWave) */}
                {filmWaveCfg.enabled && (
                  <div className="grid grid-cols-3 gap-2.5 border-t border-zinc-800/70 pt-2">
                    <label className="flex flex-col gap-1 text-[10px] text-zinc-400">
                      <div className="flex justify-between font-mono">
                        <span>Gai sóng X</span>
                        <span className="text-violet-200">{filmWaveCfg.amplitudeX}px</span>
                      </div>
                      <input
                        type="range"
                        min={4}
                        max={120}
                        step={2}
                        value={filmWaveCfg.amplitudeX}
                        onChange={(e) =>
                          handleFilmScanWaveTweak({ amplitudeX: Number(e.target.value) })
                        }
                        className="h-1.5 w-full cursor-pointer accent-violet-400"
                      />
                    </label>

                    <label className="flex flex-col gap-1 text-[10px] text-zinc-400">
                      <div className="flex justify-between font-mono">
                        <span>Dải sóng</span>
                        <span className="text-violet-200">{filmWaveCfg.bandHeight}px</span>
                      </div>
                      <input
                        type="range"
                        min={6}
                        max={64}
                        step={2}
                        value={filmWaveCfg.bandHeight}
                        onChange={(e) =>
                          handleFilmScanWaveTweak({ bandHeight: Number(e.target.value) })
                        }
                        className="h-1.5 w-full cursor-pointer accent-violet-400"
                      />
                    </label>

                    <label className="flex flex-col gap-1 text-[10px] text-zinc-400">
                      <div className="flex justify-between font-mono">
                        <span>Tốc độ Y</span>
                        <span className="text-violet-200">{filmWaveCfg.speedY}</span>
                      </div>
                      <input
                        type="range"
                        min={10}
                        max={180}
                        step={4}
                        value={filmWaveCfg.speedY}
                        onChange={(e) =>
                          handleFilmScanWaveTweak({ speedY: Number(e.target.value) })
                        }
                        className="h-1.5 w-full cursor-pointer accent-violet-400"
                      />
                    </label>
                  </div>
                )}

                {/* Contextual Sliders for Beat Directional Blur (beatBlur) */}
                {beatBlurCfg.enabled && (
                  <div className="grid grid-cols-2 gap-3 border-t border-zinc-800/70 pt-2">
                    <label className="flex flex-col gap-1 text-[10px] text-zinc-400">
                      <div className="flex justify-between font-mono">
                        <span>Độ nhòe Beat</span>
                        <span className="text-amber-200">{beatBlurCfg.strength}px</span>
                      </div>
                      <input
                        type="range"
                        min={4}
                        max={80}
                        step={2}
                        value={beatBlurCfg.strength}
                        onChange={(e) =>
                          handleBeatBlurTweak({ strength: Number(e.target.value) })
                        }
                        className="h-1.5 w-full cursor-pointer accent-amber-400"
                      />
                    </label>

                    <label className="flex flex-col gap-1 text-[10px] text-zinc-400">
                      <div className="flex justify-between font-mono">
                        <span>Góc nhòe (độ)</span>
                        <span className="text-amber-200">{beatBlurCfg.angleDeg}°</span>
                      </div>
                      <input
                        type="range"
                        min={-90}
                        max={90}
                        step={5}
                        value={beatBlurCfg.angleDeg}
                        onChange={(e) =>
                          handleBeatBlurTweak({ angleDeg: Number(e.target.value) })
                        }
                        className="h-1.5 w-full cursor-pointer accent-amber-400"
                      />
                    </label>
                  </div>
                )}
              </div>

              {/* Global Time Shift Toolbar */}
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-zinc-800/80 bg-[#0A0D14] px-2.5 py-2">
                <span className="text-[11px] font-medium text-zinc-400">
                  Dịch nhịp toàn cục:
                </span>
                <div className="flex items-center gap-1">
                  {TIME_SHIFTS.map((sh) => (
                    <button
                      key={sh.label}
                      type="button"
                      onClick={() => handleGlobalTimeShift(sh.delta)}
                      className="rounded-md border border-zinc-700/80 bg-zinc-900 px-2 py-1 font-mono text-[11px] font-medium text-zinc-200 transition hover:border-cyan-500/50 hover:text-cyan-200"
                    >
                      {sh.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Schema Validation Status + Auto-Save Indicator + Reset Preset */}
              {validationErrors.length === 0 ? (
                <div className="flex flex-wrap items-center justify-between gap-1.5 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-1.5 text-[11px] text-emerald-200">
                  <span className="flex items-center gap-1.5 font-medium">
                    <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
                    Hợp lệ ({activeScript.scenes.length} cảnh • {totalTokenCount} tokens)
                  </span>
                  <div className="flex items-center gap-2">
                    {lastSavedAt && (
                      <span className="font-mono text-[10px] text-emerald-300/75">
                        Đã lưu {formatClockTime(lastSavedAt)}
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={() => handleSelectPreset(activePresetId, true)}
                      className="inline-flex items-center gap-1 rounded border border-emerald-500/35 bg-black/25 px-1.5 py-0.5 text-[10px] text-emerald-200 transition hover:bg-black/40"
                      title="Xóa bản nháp đang sửa và khôi phục về Preset gốc"
                    >
                      <RotateCcw className="h-2.5 w-2.5" />
                      Reset Preset gốc
                    </button>
                  </div>
                </div>
              ) : (
                <div className="max-h-24 overflow-y-auto rounded-xl border border-rose-500/40 bg-rose-500/10 p-2 text-xs text-rose-200">
                  <div className="mb-1 flex items-center justify-between gap-1.5 font-semibold text-rose-300">
                    <span className="flex items-center gap-1.5">
                      <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                      {validationErrors.length} lỗi Schema:
                    </span>
                    <button
                      type="button"
                      onClick={() => handleSelectPreset(activePresetId, true)}
                      className="rounded border border-rose-400/40 px-1.5 py-0.5 text-[10px] text-rose-200 hover:bg-rose-500/20"
                    >
                      Reset Preset gốc
                    </button>
                  </div>
                  <ul className="space-y-0.5 font-mono text-[11px]">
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
                className="min-h-[210px] w-full flex-1 resize-y rounded-xl border border-zinc-800 bg-[#07090E] p-3 font-mono text-xs leading-relaxed text-zinc-200 outline-none transition focus:border-emerald-500/60"
                placeholder="Dán nội dung script.json hoặc kéo-thả file .json vào Studio..."
              />

              {/* Action Buttons: Import JSON, Format, Copy, Download */}
              <div className="flex flex-wrap items-center justify-between gap-1.5">
                <div className="flex flex-wrap items-center gap-1.5">
                  <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-cyan-500/40 bg-cyan-500/15 px-2.5 py-2 text-xs font-medium text-cyan-200 transition hover:bg-cyan-500/25">
                    <FileUp className="h-3.5 w-3.5" />
                    Tải JSON từ máy
                    <input
                      type="file"
                      accept=".json,application/json"
                      onChange={handleImportJsonInput}
                      className="hidden"
                    />
                  </label>

                  <button
                    type="button"
                    onClick={handleFormatJson}
                    className="inline-flex items-center gap-1 rounded-lg border border-zinc-700 bg-zinc-800/90 px-2.5 py-2 text-xs font-medium text-zinc-200 transition hover:bg-zinc-700"
                  >
                    <Wand2 className="h-3.5 w-3.5 text-amber-400" />
                    Format
                  </button>
                </div>

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => copyToClipboard(jsonText, 'json')}
                    className="inline-flex items-center gap-1 rounded-lg border border-zinc-700 bg-zinc-800/90 px-2.5 py-2 text-xs font-medium text-zinc-200 transition hover:bg-zinc-700"
                  >
                    <Copy className="h-3.5 w-3.5" />
                    {copiedLabel === 'json' ? 'Đã copy!' : 'Copy'}
                  </button>
                  <button
                    type="button"
                    onClick={handleDownloadJson}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3 py-2 text-xs font-semibold text-zinc-950 transition hover:bg-emerald-400"
                  >
                    <Download className="h-3.5 w-3.5" />
                    Download script.json
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* TAB 2: MEDIA & CLOUD JOB (kept mounted so live status polling continues across tab switches) */}
          <div className={activeTab === 'media' ? 'flex flex-1 flex-col overflow-hidden' : 'hidden'}>
            <CloudRenderPanel
              cloud={cloud}
              hasSchemaErrors={validationErrors.length > 0}
              previewWidth={previewWidth}
              previewHeight={previewHeight}
              onSelectResolution={handleApplyResolutionToJson}
              audioFile={audioFile}
              audioName={audioName}
              onAudioUpload={handleAudioUpload}
              onClearAudio={handleClearAudio}
              bgFile={bgFile}
              bgName={bgMediaName}
              onBgUpload={handleBgUpload}
              onClearBg={handleClearBg}
            />
          </div>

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
                  onClick={() => copyToClipboard(JSON.stringify(taps), 'taps')}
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
