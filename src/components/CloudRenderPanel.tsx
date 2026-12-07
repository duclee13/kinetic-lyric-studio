import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { unzip } from 'fflate';
import {
  AlertTriangle,
  CheckCircle2,
  Cloud,
  Download,
  ExternalLink,
  Film,
  KeyRound,
  Loader2,
  Music,
  Rocket,
  Trash2,
  XCircle,
} from 'lucide-react';
import type { OverlayScript } from '../types/overlay';

export interface CloudResolutionOption {
  label: string;
  value: string;
  width: number;
  height: number;
}

export const CLOUD_RESOLUTIONS: CloudResolutionOption[] = [
  { label: '1024×576', value: '1024x576', width: 1024, height: 576 },
  { label: '780×576', value: '780x576', width: 780, height: 576 },
  { label: '1920×1080', value: '1920x1080', width: 1920, height: 1080 },
  { label: '1080×1920', value: '1080x1920', width: 1080, height: 1920 },
];

type RenderPhase = 'idle' | 'uploading' | 'queued' | 'in_progress' | 'completed' | 'failed';

interface CloudJobStep {
  name: string;
  status: string;
  conclusion: string | null;
}

interface CloudRunState {
  jobName: string;
  runId: number | null;
  htmlUrl: string;
  status: string;
  conclusion: string | null;
  jobs: CloudJobStep[];
  artifactId: number | null;
  artifactName: string | null;
  sizeInBytes: number | null;
}

export interface CloudRenderPanelProps {
  activeScript: OverlayScript;
  hasSchemaErrors: boolean;
  previewWidth: number;
  previewHeight: number;
  onSelectResolution: (width: number, height: number) => void;
  audioFile: File | null;
  audioName: string | null;
  onAudioUpload: (e: React.ChangeEvent<HTMLInputElement>) => void;
  onClearAudio: () => void;
  bgFile: File | null;
  bgName: string | null;
  onBgUpload: (e: React.ChangeEvent<HTMLInputElement>) => void;
  onClearBg: () => void;
}

const WARN_FILE_BYTES = 3.5 * 1024 * 1024; // 3.5 MB threshold (Vercel serverless JSON payload limit 4.5 MB)
const POLL_INTERVAL_MS = 4000;

function makeDefaultJobName(): string {
  const now = new Date();
  const hh = String(now.getHours()).padStart(2, '0');
  const mm = String(now.getMinutes()).padStart(2, '0');
  return `job-${hh}${mm}`;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatElapsed(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function getFileExtension(filename: string, fallback: string): string {
  const dot = filename.lastIndexOf('.');
  if (dot === -1 || dot === filename.length - 1) return fallback;
  return filename.slice(dot + 1).toLowerCase();
}

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const commaIdx = result.indexOf(',');
      resolve(commaIdx !== -1 ? result.slice(commaIdx + 1) : result);
    };
    reader.onerror = () => reject(new Error(`Không đọc được file "${file.name}".`));
    reader.readAsDataURL(file);
  });
}

function unzipAsync(data: Uint8Array): Promise<Record<string, Uint8Array>> {
  return new Promise((resolve, reject) => {
    unzip(data, (err, files) => {
      if (err) {
        reject(err);
      } else {
        resolve(files);
      }
    });
  });
}

export const CloudRenderPanel: React.FC<CloudRenderPanelProps> = ({
  activeScript,
  hasSchemaErrors,
  previewWidth,
  previewHeight,
  onSelectResolution,
  audioFile,
  audioName,
  onAudioUpload,
  onClearAudio,
  bgFile,
  bgName,
  onBgUpload,
  onClearBg,
}) => {
  const [jobName, setJobName] = useState<string>(() => makeDefaultJobName());
  const [fps, setFps] = useState<'30' | '60'>(activeScript.meta.fps === 60 ? '60' : '30');
  const [chunks, setChunks] = useState<'1' | '2' | '4'>('1');

  const [phase, setPhase] = useState<RenderPhase>('idle');
  const [runState, setRunState] = useState<CloudRunState | null>(null);
  const [elapsedSec, setElapsedSec] = useState<number>(0);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isMissingPat, setIsMissingPat] = useState<boolean>(false);

  const [isDownloadingMp4, setIsDownloadingMp4] = useState<boolean>(false);
  const [downloadHint, setDownloadHint] = useState<string | null>(null);

  const pollTimerRef = useRef<number | null>(null);
  const startedAtMsRef = useRef<number | null>(null);

  const currentResValue = useMemo(() => {
    const matched = CLOUD_RESOLUTIONS.find(
      (r) => r.width === previewWidth && r.height === previewHeight
    );
    return matched ? matched.value : '1024x576';
  }, [previewWidth, previewHeight]);

  const totalMediaBytes = (audioFile?.size ?? 0) + (bgFile?.size ?? 0);
  const estimatedPayloadBytes = Math.round(totalMediaBytes * 1.34 + 16 * 1024);
  const isAudioLarge = (audioFile?.size ?? 0) > WARN_FILE_BYTES;
  const isPayloadNearLimit = estimatedPayloadBytes > 4.2 * 1024 * 1024;

  const isRunning = phase === 'uploading' || phase === 'queued' || phase === 'in_progress';

  const stopPolling = useCallback(() => {
    if (pollTimerRef.current !== null) {
      window.clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  // Elapsed timer while cloud job is active
  useEffect(() => {
    if (!isRunning) return;
    if (!startedAtMsRef.current) {
      startedAtMsRef.current = Date.now();
    }
    const timer = window.setInterval(() => {
      if (startedAtMsRef.current) {
        setElapsedSec(Math.max(0, Math.floor((Date.now() - startedAtMsRef.current) / 1000)));
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, [isRunning]);

  // Cleanup polling interval on unmount
  useEffect(() => {
    return () => stopPolling();
  }, [stopPolling]);

  const pollStatusOnce = useCallback(
    async (runId: number) => {
      try {
        const res = await fetch(`/api/render-status?runId=${encodeURIComponent(String(runId))}`, {
          cache: 'no-store',
        });
        const data = (await res.json()) as {
          ok?: boolean;
          code?: string;
          error?: string;
          status?: string;
          conclusion?: string | null;
          htmlUrl?: string;
          jobs?: CloudJobStep[];
          artifactId?: number | null;
          artifactName?: string | null;
          sizeInBytes?: number | null;
        };

        if (!res.ok || !data.ok) {
          if (data.code === 'MISSING_GH_PAT') {
            setIsMissingPat(true);
            setPhase('failed');
            setErrorMsg(data.error || 'Thiếu biến môi trường GH_PAT trên server.');
            stopPolling();
          }
          return;
        }

        const status = data.status || 'queued';
        const conclusion = data.conclusion ?? null;

        setRunState((prev) => ({
          jobName: prev?.jobName || jobName,
          runId,
          htmlUrl: data.htmlUrl || prev?.htmlUrl || '',
          status,
          conclusion,
          jobs: data.jobs || prev?.jobs || [],
          artifactId: data.artifactId ?? prev?.artifactId ?? null,
          artifactName: data.artifactName ?? prev?.artifactName ?? null,
          sizeInBytes: data.sizeInBytes ?? prev?.sizeInBytes ?? null,
        }));

        if (status === 'completed') {
          stopPolling();
          if (conclusion === 'success') {
            setPhase('completed');
          } else {
            setPhase('failed');
            setErrorMsg(
              `GitHub Actions kết thúc với trạng thái "${conclusion || 'failed'}". Hãy mở link GitHub Actions để xem log chi tiết.`
            );
          }
        } else if (status === 'in_progress') {
          setPhase('in_progress');
        } else {
          setPhase('queued');
        }
      } catch {
        // Keep polling on transient network blips
      }
    },
    [jobName, stopPolling]
  );

  const handleStartCloudRender = async () => {
    if (hasSchemaErrors) {
      setErrorMsg('Script JSON đang có lỗi Schema. Hãy sửa lỗi ở tab JSON Director trước khi render.');
      return;
    }

    stopPolling();
    setErrorMsg(null);
    setIsMissingPat(false);
    setDownloadHint(null);
    setRunState(null);
    setElapsedSec(0);
    startedAtMsRef.current = Date.now();
    setPhase('uploading');

    try {
      const trimmedJob = jobName.trim() || makeDefaultJobName();
      const payload: Record<string, unknown> = {
        jobName: trimmedJob,
        script: activeScript,
        resolution: currentResValue,
        fps: Number(fps),
        chunks: Number(chunks),
      };

      if (audioFile) {
        payload.audioBase64 = await fileToBase64(audioFile);
        payload.audioExt = getFileExtension(audioFile.name, 'mp3');
      }

      if (bgFile) {
        payload.bgBase64 = await fileToBase64(bgFile);
        payload.bgExt = getFileExtension(bgFile.name, 'jpg');
      }

      const res = await fetch('/api/render-start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      if (res.status === 413) {
        setPhase('failed');
        setErrorMsg(
          'Tổng dung lượng request vượt giới hạn 4.5MB của Vercel Serverless (413 Payload Too Large). Hãy nén nhỏ file nhạc/nền dưới 3.2MB hoặc push file trực tiếp lên Git.'
        );
        return;
      }

      let data: {
        ok?: boolean;
        code?: string;
        error?: string;
        jobName?: string;
        runId?: number | null;
        htmlUrl?: string;
      };
      try {
        data = (await res.json()) as typeof data;
      } catch {
        setPhase('failed');
        setErrorMsg(
          `Không gọi được /api/render-start (HTTP ${res.status}). Endpoint Serverless chỉ hoạt động khi đã deploy lên Vercel (hoặc chạy vercel dev).`
        );
        return;
      }

      if (!res.ok || !data.ok) {
        if (data.code === 'MISSING_GH_PAT') {
          setIsMissingPat(true);
        }
        setPhase('failed');
        setErrorMsg(data.error || `Không thể khởi chạy Cloud Render (HTTP ${res.status}).`);
        return;
      }

      const startedRunId = data.runId ?? null;
      const finalJob = data.jobName || trimmedJob;
      setJobName(finalJob);
      setRunState({
        jobName: finalJob,
        runId: startedRunId,
        htmlUrl: data.htmlUrl || '',
        status: 'queued',
        conclusion: null,
        jobs: [],
        artifactId: null,
        artifactName: null,
        sizeInBytes: null,
      });
      setPhase('queued');

      if (startedRunId) {
        // Immediate check after 2.5s, then auto-poll every 4 seconds
        window.setTimeout(() => {
          void pollStatusOnce(startedRunId);
        }, 2500);
        pollTimerRef.current = window.setInterval(() => {
          void pollStatusOnce(startedRunId);
        }, POLL_INTERVAL_MS);
      } else {
        setPhase('failed');
        setErrorMsg(
          'Workflow đã được kích hoạt trên GitHub nhưng chưa nhận được runId tức thời. Hãy bấm link GitHub Actions bên dưới để theo dõi trực tiếp.'
        );
      }
    } catch (err) {
      setPhase('failed');
      setErrorMsg(
        err instanceof Error ? err.message : 'Lỗi kết nối tới API Cloud Render.'
      );
    }
  };

  const handleDownloadMp4 = async () => {
    if (!runState?.artifactId || isDownloadingMp4) return;
    setIsDownloadingMp4(true);
    setDownloadHint('Đang tải gói artifact từ GitHub...');
    setErrorMsg(null);

    try {
      const res = await fetch(
        `/api/render-download?artifactId=${encodeURIComponent(String(runState.artifactId))}`
      );
      if (!res.ok) {
        let msg = `Không thể tải artifact (HTTP ${res.status}).`;
        try {
          const errJson = (await res.json()) as { error?: string; code?: string };
          if (errJson.code === 'MISSING_GH_PAT') setIsMissingPat(true);
          if (errJson.error) msg = errJson.error;
        } catch {
          // Non-JSON error body
        }
        throw new Error(msg);
      }

      const zipBuf = await res.arrayBuffer();
      setDownloadHint('Đang giải nén file .mp4 bằng fflate...');

      const files = await unzipAsync(new Uint8Array(zipBuf));
      const fileNames = Object.keys(files);
      const mp4Entry = fileNames.find((name) => name.toLowerCase().endsWith('.mp4'));

      if (mp4Entry && files[mp4Entry]) {
        const mp4Bytes = files[mp4Entry];
        const blob = new Blob([mp4Bytes.slice()], { type: 'video/mp4' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        const cleanName = mp4Entry.split('/').pop() || `output_${runState.jobName}.mp4`;
        link.href = url;
        link.download = cleanName;
        document.body.appendChild(link);
        link.click();
        link.remove();
        URL.revokeObjectURL(url);
        setDownloadHint(`Đã tải xong ${cleanName} (${formatBytes(mp4Bytes.byteLength)})!`);
      } else {
        // Safe fallback if zip doesn't contain an .mp4 file
        const blob = new Blob([zipBuf], { type: 'application/zip' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `${runState.artifactName || `output_${runState.jobName}`}.zip`;
        document.body.appendChild(link);
        link.click();
        link.remove();
        URL.revokeObjectURL(url);
        setDownloadHint('Đã tải về gói zip artifact.');
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Lỗi khi tải & giải nén video MP4.');
      setDownloadHint(null);
    } finally {
      setIsDownloadingMp4(false);
    }
  };

  const stepIndex =
    phase === 'completed'
      ? 3
      : phase === 'in_progress'
        ? 2
        : phase === 'queued' || phase === 'uploading'
          ? 1
          : 0;

  return (
    <div className="flex flex-1 flex-col gap-3.5 overflow-y-auto p-4">
      {/* Header + Job Name */}
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <h2 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-cyan-300">
            <Cloud className="h-4 w-4" />
            Cloud Render One-Click (GitHub Actions VM)
          </h2>
          <span className="rounded-md border border-zinc-800 bg-zinc-900 px-2 py-0.5 font-mono text-[10px] text-zinc-400">
            0% tải local
          </span>
        </div>

        <div>
          <label className="mb-1 block text-[11px] font-medium text-zinc-400">
            Tên Job (tự chuẩn hóa slug & chống trùng)
          </label>
          <input
            type="text"
            value={jobName}
            disabled={isRunning}
            onChange={(e) => setJobName(e.target.value)}
            placeholder="vd: job-2015 hoặc bai-hat-moi"
            className="w-full rounded-lg border border-zinc-800 bg-[#07090E] px-3 py-2 font-mono text-xs text-zinc-100 outline-none transition focus:border-cyan-500/60 disabled:opacity-50"
          />
        </div>
      </div>

      {/* Media Uploads */}
      <div className="space-y-2">
        {/* Audio Upload */}
        <div className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5 overflow-hidden">
              <Music className="h-4 w-4 shrink-0 text-emerald-400" />
              <div className="truncate">
                <p className="truncate text-xs font-medium text-zinc-200">
                  {audioName || 'Nhạc nền (.mp3 / .wav / .m4a)'}
                </p>
                <p className="text-[11px] text-zinc-500">
                  {audioFile
                    ? `Dung lượng: ${formatBytes(audioFile.size)} • Tự mux AAC 192k trên VM`
                    : 'Xem thử sóng âm Web Audio & tự động mux vào MP4'}
                </p>
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              {audioFile && (
                <button
                  type="button"
                  disabled={isRunning}
                  onClick={onClearAudio}
                  className="rounded-lg border border-zinc-700 p-1.5 text-zinc-400 hover:text-rose-400 disabled:opacity-40"
                  title="Gỡ nhạc"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              )}
              <label className="cursor-pointer rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-1.5 text-xs font-medium text-emerald-200 transition hover:bg-emerald-500/25">
                Chọn nhạc
                <input
                  type="file"
                  accept="audio/*,.mp3,.wav,.m4a"
                  disabled={isRunning}
                  onChange={onAudioUpload}
                  className="hidden"
                />
              </label>
            </div>
          </div>

          {(isAudioLarge || isPayloadNearLimit) && (
            <div className="mt-2 flex items-start gap-1.5 rounded-lg border border-amber-500/35 bg-amber-500/10 px-2.5 py-1.5 text-[11px] leading-snug text-amber-200">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
              <span>
                {isAudioLarge
                  ? `File nhạc > 3.5MB (${formatBytes(audioFile!.size)}). `
                  : ''}
                Ước tính payload gửi Vercel Serverless ~{formatBytes(estimatedPayloadBytes)} / giới hạn 4.5MB. Nên nén MP3 128kbps hoặc ảnh nền nhẹ hơn nếu gặp lỗi 413.
              </span>
            </div>
          )}
        </div>

        {/* Background Upload */}
        <div className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5 overflow-hidden">
              <Film className="h-4 w-4 shrink-0 text-pink-400" />
              <div className="truncate">
                <p className="truncate text-xs font-medium text-zinc-200">
                  {bgName || 'Ảnh / Video nền (Mode Aesthetic)'}
                </p>
                <p className="text-[11px] text-zinc-500">
                  {bgFile
                    ? `Dung lượng: ${formatBytes(bgFile.size)} • Tự phủ RGBA + vignette trên VM`
                    : 'Tùy chọn bg.jpg / bg.mp4 để ghép dưới khung kính bo góc'}
                </p>
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              {bgFile && (
                <button
                  type="button"
                  disabled={isRunning}
                  onClick={onClearBg}
                  className="rounded-lg border border-zinc-700 p-1.5 text-zinc-400 hover:text-rose-400 disabled:opacity-40"
                  title="Gỡ nền"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              )}
              <label className="cursor-pointer rounded-lg border border-pink-500/40 bg-pink-500/15 px-2.5 py-1.5 text-xs font-medium text-pink-200 transition hover:bg-pink-500/25">
                Chọn nền
                <input
                  type="file"
                  accept="image/*,video/*,.mp4,.jpg,.jpeg,.png,.webm"
                  disabled={isRunning}
                  onChange={onBgUpload}
                  className="hidden"
                />
              </label>
            </div>
          </div>
        </div>
      </div>

      {/* Quick Cloud Render Config: Resolution, FPS, VM Chunks */}
      <div className="grid grid-cols-1 gap-2.5 rounded-xl border border-zinc-800/90 bg-[#0A0D14] p-3">
        <div>
          <span className="mb-1.5 block text-[11px] font-medium text-zinc-400">
            Độ phân giải (Resolution)
          </span>
          <div className="grid grid-cols-4 gap-1.5">
            {CLOUD_RESOLUTIONS.map((opt) => {
              const selected = currentResValue === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  disabled={isRunning}
                  onClick={() => onSelectResolution(opt.width, opt.height)}
                  className={`rounded-lg border py-1.5 font-mono text-[11px] transition disabled:opacity-50 ${
                    selected
                      ? 'border-cyan-400/70 bg-cyan-500/15 text-cyan-200'
                      : 'border-zinc-800 bg-zinc-900/80 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2.5">
          <div>
            <span className="mb-1.5 block text-[11px] font-medium text-zinc-400">
              Khung hình (FPS)
            </span>
            <div className="grid grid-cols-2 gap-1.5">
              {(['30', '60'] as const).map((val) => (
                <button
                  key={val}
                  type="button"
                  disabled={isRunning}
                  onClick={() => setFps(val)}
                  className={`rounded-lg border py-1.5 font-mono text-xs transition disabled:opacity-50 ${
                    fps === val
                      ? 'border-emerald-500/70 bg-emerald-500/15 text-emerald-200'
                      : 'border-zinc-800 bg-zinc-900/80 text-zinc-400 hover:border-zinc-700'
                  }`}
                >
                  {val} fps
                </button>
              ))}
            </div>
          </div>

          <div>
            <span className="mb-1.5 block text-[11px] font-medium text-zinc-400">
              VM Chunks (mặc định 1)
            </span>
            <div className="grid grid-cols-3 gap-1.5">
              {(['1', '2', '4'] as const).map((val) => (
                <button
                  key={val}
                  type="button"
                  disabled={isRunning}
                  onClick={() => setChunks(val)}
                  className={`rounded-lg border py-1.5 font-mono text-xs transition disabled:opacity-50 ${
                    chunks === val
                      ? 'border-pink-500/70 bg-pink-500/15 text-pink-200'
                      : 'border-zinc-800 bg-zinc-900/80 text-zinc-400 hover:border-zinc-700'
                  }`}
                >
                  {val} VM
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>

      {/* Primary Action Button */}
      <button
        type="button"
        disabled={isRunning || hasSchemaErrors}
        onClick={handleStartCloudRender}
        className="flex w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-emerald-500 to-cyan-500 px-4 py-3 text-sm font-bold text-zinc-950 shadow-lg shadow-emerald-500/15 transition hover:from-emerald-400 hover:to-cyan-400 disabled:cursor-not-allowed disabled:opacity-50"
      >
        {isRunning ? (
          <>
            <Loader2 className="h-4 w-4 animate-spin" />
            {phase === 'uploading'
              ? 'Đang đẩy Job lên GitHub...'
              : phase === 'queued'
                ? `Đang chờ VM (Queued) • ${formatElapsed(elapsedSec)}`
                : `Đang Render trên Cloud VM • ${formatElapsed(elapsedSec)}`}
          </>
        ) : (
          <>
            <Rocket className="h-4 w-4" />
            Render trên Cloud VM
          </>
        )}
      </button>

      {/* Live Progress / Completed Card */}
      {(phase !== 'idle' || runState) && (
        <div className="space-y-2.5 rounded-xl border border-zinc-800 bg-[#080B12] p-3.5">
          {/* Status Row + Running Timer */}
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              {phase === 'completed' ? (
                <CheckCircle2 className="h-4 w-4 text-emerald-400" />
              ) : phase === 'failed' ? (
                <XCircle className="h-4 w-4 text-rose-400" />
              ) : (
                <Loader2 className="h-4 w-4 animate-spin text-cyan-400" />
              )}
              <span className="text-xs font-semibold text-white">
                {phase === 'uploading' && 'Đang đẩy script & media...'}
                {phase === 'queued' && 'Queued — Đang khởi động Ubuntu VM'}
                {phase === 'in_progress' && 'In Progress — Đang render frame & FFmpeg'}
                {phase === 'completed' && 'Completed — Video MP4 đã sẵn sàng!'}
                {phase === 'failed' && 'Render thất bại'}
              </span>
            </div>

            <span className="rounded-md border border-zinc-800 bg-zinc-900 px-2 py-0.5 font-mono text-[11px] text-cyan-300">
              {formatElapsed(elapsedSec)}
            </span>
          </div>

          {/* 3-Stage Visual Stepper: Queued -> In Progress -> Completed */}
          <div className="grid grid-cols-3 gap-1.5 text-center font-mono text-[10px]">
            {[
              { idx: 1, label: '1. Queued' },
              { idx: 2, label: '2. In Progress' },
              { idx: 3, label: '3. Completed' },
            ].map((st) => {
              const reached = stepIndex >= st.idx;
              const current = stepIndex === st.idx && phase !== 'completed' && phase !== 'failed';
              return (
                <div
                  key={st.idx}
                  className={`rounded-md border py-1 transition ${
                    phase === 'completed' && st.idx === 3
                      ? 'border-emerald-500/60 bg-emerald-500/15 text-emerald-300'
                      : current
                        ? 'border-cyan-400/60 bg-cyan-500/15 text-cyan-200'
                        : reached
                          ? 'border-zinc-700 bg-zinc-800/80 text-zinc-200'
                          : 'border-zinc-800/80 bg-zinc-900/40 text-zinc-500'
                  }`}
                >
                  {st.label}
                </div>
              );
            })}
          </div>

          {/* Per-job badges from GitHub Actions */}
          {runState && runState.jobs.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {runState.jobs.map((j, idx) => (
                <span
                  key={`${j.name}-${idx}`}
                  className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[10px] ${
                    j.conclusion === 'success'
                      ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                      : j.status === 'in_progress'
                        ? 'border-cyan-500/30 bg-cyan-500/10 text-cyan-200'
                        : j.conclusion === 'failure'
                          ? 'border-rose-500/40 bg-rose-500/10 text-rose-300'
                          : 'border-zinc-800 bg-zinc-900 text-zinc-400'
                  }`}
                >
                  {j.name}: {j.conclusion || j.status}
                </span>
              ))}
            </div>
          )}

          {/* Direct Download MP4 Button (unpacked automatically in browser with fflate) */}
          {phase === 'completed' && runState?.artifactId && (
            <div className="space-y-1.5 pt-1">
              <button
                type="button"
                disabled={isDownloadingMp4}
                onClick={handleDownloadMp4}
                className="flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-500 px-4 py-2.5 text-xs font-bold text-zinc-950 transition hover:bg-emerald-400 disabled:opacity-60"
              >
                {isDownloadingMp4 ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    {downloadHint || 'Đang tải & giải nén MP4...'}
                  </>
                ) : (
                  <>
                    <Download className="h-4 w-4" />
                    Tải Video MP4{' '}
                    {runState.sizeInBytes ? `(${formatBytes(runState.sizeInBytes)})` : ''}
                  </>
                )}
              </button>
              {!isDownloadingMp4 && downloadHint && (
                <p className="text-center text-[11px] text-emerald-300">{downloadHint}</p>
              )}
            </div>
          )}

          {/* Meta footer + link to GitHub run */}
          {runState && (
            <div className="flex items-center justify-between border-t border-zinc-800/80 pt-2 text-[11px] text-zinc-400">
              <span className="truncate font-mono">
                job: <strong className="text-zinc-200">{runState.jobName}</strong>
                {runState.runId ? ` (#${runState.runId})` : ''}
              </span>
              {runState.htmlUrl && (
                <a
                  href={runState.htmlUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex shrink-0 items-center gap-1 text-cyan-400 hover:text-cyan-300"
                >
                  Xem log GitHub
                  <ExternalLink className="h-3 w-3" />
                </a>
              )}
            </div>
          )}
        </div>
      )}

      {/* Error Message Banner */}
      {errorMsg && (
        <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-3 text-xs leading-relaxed text-rose-200">
          <div className="flex items-start gap-2">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
            <span>{errorMsg}</span>
          </div>
        </div>
      )}

      {/* Missing GH_PAT Setup Guide */}
      {isMissingPat && (
        <div className="space-y-1.5 rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-100">
          <div className="flex items-center gap-1.5 font-semibold text-amber-300">
            <KeyRound className="h-4 w-4" />
            Hướng dẫn cấu hình biến môi trường GH_PAT trên Vercel
          </div>
          <ol className="list-inside list-decimal space-y-1 text-[11px] leading-relaxed text-amber-200/90">
            <li>
              Tạo <strong>Fine-Grained Personal Access Token</strong> trên GitHub cho repo{' '}
              <code className="rounded bg-black/40 px-1 py-0.5">duclee13/kinetic-lyric-studio</code>{' '}
              với quyền <strong>Contents: Read &amp; Write</strong> và{' '}
              <strong>Actions: Read &amp; Write</strong>.
            </li>
            <li>
              Vào <strong>Vercel Dashboard → Settings → Environment Variables</strong>, thêm{' '}
              <code className="rounded bg-black/40 px-1 py-0.5">GH_PAT</code> (giá trị token vừa tạo).
            </li>
            <li>
              Nhấn <strong>Redeploy</strong> trên Vercel rồi bấm lại nút{' '}
              <strong>Render trên Cloud VM</strong>.
            </li>
          </ol>
        </div>
      )}
    </div>
  );
};
