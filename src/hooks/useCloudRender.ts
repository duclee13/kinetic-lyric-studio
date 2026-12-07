import { useCallback, useEffect, useRef, useState } from 'react';
import { unzip } from 'fflate';
import type { OverlayScript, RenderMode } from '../types/overlay';

export type RenderPhase =
  | 'idle'
  | 'uploading'
  | 'queued'
  | 'in_progress'
  | 'completed'
  | 'failed';

export interface CloudJobStep {
  name: string;
  status: string;
  conclusion: string | null;
}

export interface CloudRunState {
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

export interface RenderHistoryItem {
  id: string;
  jobName: string;
  runId: number | null;
  mode: RenderMode;
  resolution: string;
  fps: number;
  createdAt: string;
  status: string;
  conclusion: string | null;
  htmlUrl: string;
  artifactId: number | null;
  artifactName: string | null;
  sizeInBytes: number | null;
}

export interface CloudHealthState {
  checked: boolean;
  reachable: boolean;
  configured: boolean;
  repo: string;
}

export interface UseCloudRenderParams {
  activeScript: OverlayScript;
  hasSchemaErrors: boolean;
  resolution: string;
  audioFile: File | null;
  bgFile: File | null;
}

const HISTORY_STORAGE_KEY = 'kls_render_history_v1';
const MAX_HISTORY_ITEMS = 10;
const POLL_INTERVAL_MS = 4000;

export function makeDefaultJobName(): string {
  const now = new Date();
  const hh = String(now.getHours()).padStart(2, '0');
  const mm = String(now.getMinutes()).padStart(2, '0');
  return `job-${hh}${mm}`;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatElapsed(sec: number): string {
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
      if (err) reject(err);
      else resolve(files);
    });
  });
}

function loadHistory(): RenderHistoryItem[] {
  try {
    const raw = localStorage.getItem(HISTORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.slice(0, MAX_HISTORY_ITEMS) as RenderHistoryItem[];
  } catch {
    return [];
  }
}

function persistHistory(items: RenderHistoryItem[]): void {
  try {
    localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(items.slice(0, MAX_HISTORY_ITEMS)));
  } catch {
    // Ignore storage quota errors
  }
}

export function useCloudRender({
  activeScript,
  hasSchemaErrors,
  resolution,
  audioFile,
  bgFile,
}: UseCloudRenderParams) {
  const [jobName, setJobName] = useState<string>(() => makeDefaultJobName());
  const [fps, setFps] = useState<'30' | '60'>(activeScript.meta.fps === 60 ? '60' : '30');
  const [chunks, setChunks] = useState<'1' | '2' | '4'>('1');

  const [health, setHealth] = useState<CloudHealthState>({
    checked: false,
    reachable: false,
    configured: false,
    repo: 'duclee13/kinetic-lyric-studio',
  });

  const [phase, setPhase] = useState<RenderPhase>('idle');
  const [runState, setRunState] = useState<CloudRunState | null>(null);
  const [elapsedSec, setElapsedSec] = useState<number>(0);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [showPatGuide, setShowPatGuide] = useState<boolean>(false);

  const [downloadingArtifactId, setDownloadingArtifactId] = useState<number | null>(null);
  const [downloadHint, setDownloadHint] = useState<string | null>(null);

  const [history, setHistory] = useState<RenderHistoryItem[]>(() => loadHistory());
  const [refreshingRunId, setRefreshingRunId] = useState<number | null>(null);

  const pollTimerRef = useRef<number | null>(null);
  const startedAtMsRef = useRef<number | null>(null);

  const isRunning = phase === 'uploading' || phase === 'queued' || phase === 'in_progress';

  const upsertHistory = useCallback((entry: RenderHistoryItem) => {
    setHistory((prev) => {
      const filtered = prev.filter((item) => {
        if (entry.runId && item.runId === entry.runId) return false;
        return item.id !== entry.id;
      });
      const next = [entry, ...filtered].slice(0, MAX_HISTORY_ITEMS);
      persistHistory(next);
      return next;
    });
  }, []);

  const updateHistoryByRunId = useCallback(
    (runId: number, patch: Partial<RenderHistoryItem>) => {
      setHistory((prev) => {
        const next = prev.map((item) =>
          item.runId === runId ? { ...item, ...patch } : item
        );
        persistHistory(next);
        return next;
      });
    },
    []
  );

  const clearHistory = useCallback(() => {
    setHistory([]);
    persistHistory([]);
  }, []);

  const checkHealth = useCallback(async () => {
    try {
      const res = await fetch('/api/health', { cache: 'no-store' });
      if (!res.ok) {
        setHealth((prev) => ({ ...prev, checked: true, reachable: false, configured: false }));
        return;
      }
      const data = (await res.json()) as {
        configured?: boolean;
        repo?: string;
      };
      setHealth({
        checked: true,
        reachable: true,
        configured: Boolean(data.configured),
        repo: data.repo || 'duclee13/kinetic-lyric-studio',
      });
    } catch {
      setHealth((prev) => ({ ...prev, checked: true, reachable: false, configured: false }));
    }
  }, []);

  useEffect(() => {
    void checkHealth();
  }, [checkHealth]);

  const stopPolling = useCallback(() => {
    if (pollTimerRef.current !== null) {
      window.clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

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

  useEffect(() => {
    return () => stopPolling();
  }, [stopPolling]);

  const fetchRunStatus = useCallback(async (runId: number) => {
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
    return { res, data };
  }, []);

  const pollStatusOnce = useCallback(
    async (runId: number) => {
      try {
        const { res, data } = await fetchRunStatus(runId);

        if (!res.ok || !data.ok) {
          if (data.code === 'MISSING_GH_PAT') {
            setShowPatGuide(true);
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

        updateHistoryByRunId(runId, {
          status,
          conclusion,
          htmlUrl: data.htmlUrl || undefined,
          artifactId: data.artifactId ?? null,
          artifactName: data.artifactName ?? null,
          sizeInBytes: data.sizeInBytes ?? null,
        });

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
        // Keep polling through brief network hiccups
      }
    },
    [fetchRunStatus, jobName, stopPolling, updateHistoryByRunId]
  );

  const refreshHistoryItem = useCallback(
    async (item: RenderHistoryItem) => {
      if (!item.runId) return;
      setRefreshingRunId(item.runId);
      try {
        const { res, data } = await fetchRunStatus(item.runId);
        if (res.ok && data.ok) {
          updateHistoryByRunId(item.runId, {
            status: data.status || item.status,
            conclusion: data.conclusion ?? item.conclusion,
            htmlUrl: data.htmlUrl || item.htmlUrl,
            artifactId: data.artifactId ?? item.artifactId,
            artifactName: data.artifactName ?? item.artifactName,
            sizeInBytes: data.sizeInBytes ?? item.sizeInBytes,
          });
        } else if (data.code === 'MISSING_GH_PAT') {
          setShowPatGuide(true);
        }
      } catch {
        // Non-fatal
      } finally {
        setRefreshingRunId(null);
      }
    },
    [fetchRunStatus, updateHistoryByRunId]
  );

  const startCloudRender = useCallback(async () => {
    if (hasSchemaErrors) {
      setErrorMsg('Script JSON đang có lỗi Schema. Hãy sửa lỗi ở tab JSON Director trước khi render.');
      return;
    }

    stopPolling();
    setErrorMsg(null);
    setShowPatGuide(false);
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
        resolution,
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
          'Tổng dung lượng request vượt giới hạn 4.5MB của Vercel Serverless (413 Payload Too Large). Hãy nén nhỏ file nhạc/nền dưới 3.2MB hoặc push trực tiếp qua Git.'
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
          `Không gọi được /api/render-start (HTTP ${res.status}). Serverless API hoạt động trực tiếp trên bản deploy Vercel.`
        );
        return;
      }

      if (!res.ok || !data.ok) {
        if (data.code === 'MISSING_GH_PAT') {
          setShowPatGuide(true);
        }
        setPhase('failed');
        setErrorMsg(data.error || `Không thể khởi chạy Cloud Render (HTTP ${res.status}).`);
        return;
      }

      const startedRunId = data.runId ?? null;
      const finalJob = data.jobName || trimmedJob;
      const htmlUrl = data.htmlUrl || '';
      setJobName(finalJob);

      setRunState({
        jobName: finalJob,
        runId: startedRunId,
        htmlUrl,
        status: 'queued',
        conclusion: null,
        jobs: [],
        artifactId: null,
        artifactName: null,
        sizeInBytes: null,
      });

      upsertHistory({
        id: startedRunId ? String(startedRunId) : `job-${Date.now()}`,
        jobName: finalJob,
        runId: startedRunId,
        mode: activeScript.meta.mode,
        resolution,
        fps: Number(fps),
        createdAt: new Date().toISOString(),
        status: 'queued',
        conclusion: null,
        htmlUrl,
        artifactId: null,
        artifactName: null,
        sizeInBytes: null,
      });

      setPhase('queued');

      if (startedRunId) {
        window.setTimeout(() => {
          void pollStatusOnce(startedRunId);
        }, 2500);
        pollTimerRef.current = window.setInterval(() => {
          void pollStatusOnce(startedRunId);
        }, POLL_INTERVAL_MS);
      } else {
        setPhase('failed');
        setErrorMsg(
          'Workflow đã được kích hoạt trên GitHub nhưng chưa nhận được runId tức thời. Hãy bấm link GitHub Actions để theo dõi trực tiếp.'
        );
      }
    } catch (err) {
      setPhase('failed');
      setErrorMsg(err instanceof Error ? err.message : 'Lỗi kết nối tới API Cloud Render.');
    }
  }, [
    activeScript,
    audioFile,
    bgFile,
    chunks,
    fps,
    hasSchemaErrors,
    jobName,
    pollStatusOnce,
    resolution,
    stopPolling,
    upsertHistory,
  ]);

  const downloadArtifactMp4 = useCallback(
    async (
      artifactId: number,
      fallbackJobName: string,
      fallbackArtifactName?: string | null
    ) => {
      if (downloadingArtifactId !== null) return;
      setDownloadingArtifactId(artifactId);
      setDownloadHint('Đang tải gói artifact từ GitHub...');
      setErrorMsg(null);

      try {
        const res = await fetch(
          `/api/render-download?artifactId=${encodeURIComponent(String(artifactId))}`
        );
        if (!res.ok) {
          let msg = `Không thể tải artifact (HTTP ${res.status}).`;
          try {
            const errJson = (await res.json()) as { error?: string; code?: string };
            if (errJson.code === 'MISSING_GH_PAT') setShowPatGuide(true);
            if (errJson.error) msg = errJson.error;
          } catch {
            // Non-JSON error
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
          const cleanName = mp4Entry.split('/').pop() || `output_${fallbackJobName}.mp4`;
          link.href = url;
          link.download = cleanName;
          document.body.appendChild(link);
          link.click();
          link.remove();
          URL.revokeObjectURL(url);
          setDownloadHint(`Đã tải xong ${cleanName} (${formatBytes(mp4Bytes.byteLength)})!`);
        } else {
          const blob = new Blob([zipBuf], { type: 'application/zip' });
          const url = URL.createObjectURL(blob);
          const link = document.createElement('a');
          link.href = url;
          link.download = `${fallbackArtifactName || `output_${fallbackJobName}`}.zip`;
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
        setDownloadingArtifactId(null);
      }
    },
    [downloadingArtifactId]
  );

  return {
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
  };
}

export type CloudRenderController = ReturnType<typeof useCloudRender>;
