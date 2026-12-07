import React, { useMemo } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Cloud,
  Download,
  ExternalLink,
  Film,
  History,
  KeyRound,
  Loader2,
  Music,
  RefreshCw,
  Rocket,
  Trash2,
  XCircle,
} from 'lucide-react';
import {
  formatBytes,
  formatElapsed,
  type CloudRenderController,
} from '../hooks/useCloudRender';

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

export interface CloudRenderPanelProps {
  cloud: CloudRenderController;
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

const WARN_FILE_BYTES = 3.5 * 1024 * 1024;

function formatShortTimestamp(iso: string): string {
  try {
    const d = new Date(iso);
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    const mo = String(d.getMonth() + 1).padStart(2, '0');
    return `${hh}:${mm} ${dd}/${mo}`;
  } catch {
    return '';
  }
}

export const CloudRenderPanel: React.FC<CloudRenderPanelProps> = ({
  cloud,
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
  const {
    jobName,
    setJobName,
    fps,
    setFps,
    chunks,
    setChunks,
    health,
    checkHealth,
    phase,
    isRunning,
    runState,
    elapsedSec,
    errorMsg,
    showPatGuide,
    setShowPatGuide,
    downloadingArtifactId,
    downloadHint,
    history,
    refreshingRunId,
    startCloudRender,
    downloadArtifactMp4,
    refreshHistoryItem,
    clearHistory,
  } = cloud;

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

  const stepIndex =
    phase === 'completed'
      ? 3
      : phase === 'in_progress'
        ? 2
        : phase === 'queued' || phase === 'uploading'
          ? 1
          : 0;

  return (
    <div className="flex flex-1 flex-col gap-3 overflow-y-auto p-4">
      {/* Header + Cloud Health Status */}
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-cyan-300">
            <Cloud className="h-4 w-4" />
            Cloud Render One-Click
          </h2>

          <div className="flex items-center gap-1.5">
            {health.checked ? (
              health.configured ? (
                <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/35 bg-emerald-500/10 px-2.5 py-0.5 text-[10px] font-medium text-emerald-300">
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                  Cloud VM sẵn sàng ({health.repo})
                </span>
              ) : (
                <button
                  type="button"
                  onClick={() => setShowPatGuide((prev) => !prev)}
                  className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/40 bg-amber-500/10 px-2.5 py-0.5 text-[10px] font-medium text-amber-200 transition hover:bg-amber-500/20"
                >
                  <span className="h-1.5 w-1.5 rounded-full bg-amber-400" />
                  {health.reachable ? 'Chưa gắn GH_PAT • Hướng dẫn' : 'Kiểm tra GH_PAT'}
                </button>
              )
            ) : (
              <span className="text-[10px] text-zinc-500">Đang kiểm tra Cloud VM...</span>
            )}
            <button
              type="button"
              onClick={() => void checkHealth()}
              className="rounded-md border border-zinc-800 bg-zinc-900 p-1 text-zinc-400 transition hover:border-zinc-700 hover:text-zinc-200"
              title="Kiểm tra lại kết nối /api/health"
            >
              <RefreshCw className="h-3 w-3" />
            </button>
          </div>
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

      {/* Missing GH_PAT Setup Guide */}
      {(showPatGuide || (health.checked && health.reachable && !health.configured)) && (
        <div className="space-y-1.5 rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-100">
          <div className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-1.5 font-semibold text-amber-300">
              <KeyRound className="h-4 w-4" />
              Cấu hình biến môi trường GH_PAT trên Vercel
            </span>
            {showPatGuide && (
              <button
                type="button"
                onClick={() => setShowPatGuide(false)}
                className="text-[10px] text-amber-300/70 hover:text-amber-200"
              >
                Ẩn
              </button>
            )}
          </div>
          <ol className="list-inside list-decimal space-y-1 text-[11px] leading-relaxed text-amber-200/90">
            <li>
              Tạo <strong>Fine-Grained PAT</strong> trên GitHub cho repo{' '}
              <code className="rounded bg-black/40 px-1 py-0.5">{health.repo}</code> với quyền{' '}
              <strong>Contents: Read &amp; Write</strong> và{' '}
              <strong>Actions: Read &amp; Write</strong>.
            </li>
            <li>
              Vào <strong>Vercel → Settings → Environment Variables</strong>, thêm{' '}
              <code className="rounded bg-black/40 px-1 py-0.5">GH_PAT</code> rồi bấm{' '}
              <strong>Redeploy</strong>.
            </li>
          </ol>
        </div>
      )}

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
                    : 'Kéo thả hoặc chọn file nhạc để xem sóng âm & mux MP4'}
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
                Ước tính payload ~{formatBytes(estimatedPayloadBytes)} / giới hạn 4.5MB Vercel Serverless. Nên nén MP3 128kbps nếu gặp lỗi 413.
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
                    : 'Kéo thả hoặc chọn bg.jpg / bg.mp4 cho khung kính bo góc'}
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
        onClick={() => void startCloudRender()}
        className="flex w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-emerald-500 to-cyan-500 px-4 py-2.5 text-sm font-bold text-zinc-950 shadow-lg shadow-emerald-500/15 transition hover:from-emerald-400 hover:to-cyan-400 disabled:cursor-not-allowed disabled:opacity-50"
      >
        {isRunning ? (
          <>
            <Loader2 className="h-4 w-4 animate-spin" />
            {phase === 'uploading'
              ? 'Đang đẩy Job lên GitHub...'
              : phase === 'queued'
                ? `Đang xếp hàng VM • ${formatElapsed(elapsedSec)}`
                : `Đang Render trên Cloud VM • ${formatElapsed(elapsedSec)}`}
          </>
        ) : (
          <>
            <Rocket className="h-4 w-4" />
            Render trên Cloud VM
          </>
        )}
      </button>

      {/* Active Run Live Progress Card */}
      {(phase !== 'idle' || runState) && (
        <div className="space-y-2.5 rounded-xl border border-zinc-800 bg-[#080B12] p-3">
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
                {phase === 'queued' && 'Đang xếp hàng (Queued)'}
                {phase === 'in_progress' && 'Đang render VM... (In Progress)'}
                {phase === 'completed' && 'Sẵn sàng tải MP4 (Completed)'}
                {phase === 'failed' && 'Render thất bại'}
              </span>
            </div>

            <span className="rounded-md border border-zinc-800 bg-zinc-900 px-2 py-0.5 font-mono text-[11px] text-cyan-300">
              {formatElapsed(elapsedSec)}
            </span>
          </div>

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

          {phase === 'completed' && runState?.artifactId && (
            <div className="space-y-1.5 pt-1">
              <button
                type="button"
                disabled={downloadingArtifactId !== null}
                onClick={() =>
                  void downloadArtifactMp4(
                    runState.artifactId!,
                    runState.jobName,
                    runState.artifactName
                  )
                }
                className="flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-500 px-4 py-2.5 text-xs font-bold text-zinc-950 transition hover:bg-emerald-400 disabled:opacity-60"
              >
                {downloadingArtifactId === runState.artifactId ? (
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
              {downloadingArtifactId === null && downloadHint && (
                <p className="text-center text-[11px] text-emerald-300">{downloadHint}</p>
              )}
            </div>
          )}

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
        <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-2.5 text-xs leading-relaxed text-rose-200">
          <div className="flex items-start gap-2">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
            <span>{errorMsg}</span>
          </div>
        </div>
      )}

      {/* Render History (up to 10 recent cloud jobs in localStorage) */}
      <div className="rounded-xl border border-zinc-800/90 bg-[#080B12] p-3">
        <div className="mb-2 flex items-center justify-between">
          <span className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
            <History className="h-3.5 w-3.5 text-cyan-400" />
            Lịch sử Render Cloud ({history.length}/10)
          </span>
          {history.length > 0 && (
            <button
              type="button"
              onClick={clearHistory}
              className="text-[10px] text-zinc-500 transition hover:text-rose-400"
            >
              Xóa lịch sử
            </button>
          )}
        </div>

        {history.length === 0 ? (
          <p className="py-2 text-center text-[11px] text-zinc-500">
            Chưa có lịch sử render cloud nào trên trình duyệt này.
          </p>
        ) : (
          <div className="max-h-44 space-y-1.5 overflow-y-auto pr-0.5">
            {history.map((item) => {
              const isSuccess = item.status === 'completed' && item.conclusion === 'success';
              const isFailed = item.status === 'completed' && item.conclusion !== 'success';
              const isBusyDownload = downloadingArtifactId === item.artifactId && item.artifactId !== null;
              const isRefreshing = refreshingRunId === item.runId && item.runId !== null;

              return (
                <div
                  key={item.id}
                  className="flex items-center justify-between gap-2 rounded-lg border border-zinc-800/80 bg-zinc-900/60 px-2.5 py-2 text-[11px]"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate font-mono font-semibold text-zinc-200">
                        {item.jobName}
                      </span>
                      <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-[9px] uppercase text-zinc-400">
                        {item.mode}
                      </span>
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[10px] text-zinc-500">
                      <span>{formatShortTimestamp(item.createdAt)}</span>
                      <span>
                        {item.resolution} • {item.fps}fps
                      </span>
                      <span
                        className={
                          isSuccess
                            ? 'font-medium text-emerald-400'
                            : isFailed
                              ? 'font-medium text-rose-400'
                              : 'font-medium text-cyan-300'
                        }
                      >
                        {isSuccess
                          ? 'Completed'
                          : isFailed
                            ? item.conclusion || 'Failed'
                            : item.status === 'in_progress'
                              ? 'In Progress'
                              : 'Queued'}
                      </span>
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-1">
                    {item.artifactId && (
                      <button
                        type="button"
                        disabled={downloadingArtifactId !== null}
                        onClick={() =>
                          void downloadArtifactMp4(
                            item.artifactId!,
                            item.jobName,
                            item.artifactName
                          )
                        }
                        className="inline-flex items-center gap-1 rounded-md bg-emerald-500/20 px-2 py-1 text-[10px] font-semibold text-emerald-300 transition hover:bg-emerald-500/30 disabled:opacity-50"
                        title="Giải nén và tải trực tiếp file MP4"
                      >
                        {isBusyDownload ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <Download className="h-3 w-3" />
                        )}
                        MP4
                      </button>
                    )}

                    {item.runId && (
                      <button
                        type="button"
                        disabled={isRefreshing}
                        onClick={() => void refreshHistoryItem(item)}
                        className="rounded-md border border-zinc-800 bg-zinc-900 p-1 text-zinc-400 transition hover:border-zinc-700 hover:text-zinc-200 disabled:opacity-50"
                        title="Cập nhật trạng thái từ GitHub Actions"
                      >
                        <RefreshCw className={`h-3 w-3 ${isRefreshing ? 'animate-spin' : ''}`} />
                      </button>
                    )}

                    {item.htmlUrl && (
                      <a
                        href={item.htmlUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="rounded-md border border-zinc-800 bg-zinc-900 p-1 text-zinc-400 transition hover:border-zinc-700 hover:text-cyan-300"
                        title="Mở workflow run trên GitHub"
                      >
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
