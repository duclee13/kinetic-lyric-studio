import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { OverlayScene } from '../types/overlay';
import { clamp } from '../engine/prng';

export interface WaveformScrubberProps {
  currentTime: number;
  duration: number;
  peaks: number[] | null;
  scenes: OverlayScene[];
  onSeek: (timeSec: number) => void;
}

export const WaveformScrubber: React.FC<WaveformScrubberProps> = ({
  currentTime,
  duration,
  peaks,
  scenes,
  onSeek,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  const seekFromClientX = useCallback(
    (clientX: number) => {
      const el = containerRef.current;
      if (!el || duration <= 0) return;
      const rect = el.getBoundingClientRect();
      const ratio = clamp((clientX - rect.left) / Math.max(1, rect.width), 0, 1);
      onSeek(ratio * duration);
    },
    [duration, onSeek]
  );

  useEffect(() => {
    if (!isDragging) return;
    const handleMove = (e: PointerEvent) => {
      seekFromClientX(e.clientX);
    };
    const handleUp = () => {
      setIsDragging(false);
    };
    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
    return () => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
    };
  }, [isDragging, seekFromClientX]);

  // Draw waveform + scene timeline markers + playhead
  useEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    const dpr = window.devicePixelRatio || 1;
    const w = Math.max(200, container.clientWidth);
    const h = 56;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, w, h);

    // Background track
    ctx.fillStyle = '#0D1017';
    ctx.fillRect(0, 0, w, h);

    const safeDur = Math.max(0.1, duration);
    const playRatio = clamp(currentTime / safeDur, 0, 1);
    const playX = playRatio * w;

    // Scene blocks along top band
    for (let i = 0; i < scenes.length; i++) {
      const sc = scenes[i];
      const sx = clamp(sc.start / safeDur, 0, 1) * w;
      const ex = clamp(sc.end / safeDur, 0, 1) * w;
      const sw = Math.max(1.5, ex - sx - 1);
      ctx.fillStyle = i % 2 === 0 ? 'rgba(56, 189, 248, 0.14)' : 'rgba(16, 185, 129, 0.14)';
      ctx.fillRect(sx, 2, sw, 6);
    }

    // Waveform bars (real Web Audio API peaks if audio uploaded, otherwise subtle synthetic rhythm ticks)
    const barCount = peaks && peaks.length > 0 ? peaks.length : 140;
    const step = w / barCount;
    const barW = Math.max(1.2, step * 0.62);
    const midY = h * 0.56;
    const maxAmp = h * 0.34;

    for (let i = 0; i < barCount; i++) {
      const bx = i * step + (step - barW) * 0.5;
      let amp: number;
      if (peaks && peaks.length > 0) {
        amp = clamp(peaks[i], 0.06, 1);
      } else {
        amp = 0.16 + 0.18 * Math.abs(Math.sin(i * 0.35)) + (i % 8 === 0 ? 0.18 : 0);
      }

      const bh = Math.max(2, amp * maxAmp * 2);
      const isPlayed = bx <= playX;
      ctx.fillStyle = isPlayed
        ? peaks
          ? '#10B981'
          : '#38BDF8'
        : peaks
          ? 'rgba(148, 163, 184, 0.34)'
          : 'rgba(100, 116, 139, 0.24)';
      ctx.fillRect(bx, midY - bh / 2, barW, bh);
    }

    // Played progress subtle highlight tint
    const tint = ctx.createLinearGradient(0, 0, playX, 0);
    tint.addColorStop(0, 'rgba(16, 185, 129, 0.05)');
    tint.addColorStop(1, 'rgba(56, 189, 248, 0.12)');
    ctx.fillStyle = tint;
    ctx.fillRect(0, 0, playX, h);

    // Playhead needle
    ctx.fillStyle = '#F8FAFC';
    ctx.fillRect(Math.round(playX) - 1, 0, 2, h);

    ctx.fillStyle = '#10B981';
    ctx.beginPath();
    ctx.arc(playX, 7, 4, 0, Math.PI * 2);
    ctx.fill();

    ctx.restore();
  }, [currentTime, duration, peaks, scenes]);

  return (
    <div
      ref={containerRef}
      onPointerDown={(e) => {
        setIsDragging(true);
        seekFromClientX(e.clientX);
      }}
      className="relative h-14 w-full cursor-pointer select-none overflow-hidden rounded-lg border border-zinc-800/90 bg-[#0D1017] transition-colors hover:border-zinc-700"
      title="Kéo hoặc click để tua đến frame bất kỳ"
    >
      <canvas ref={canvasRef} className="block h-full w-full" />
      <div className="pointer-events-none absolute bottom-1 right-2 text-[10px] font-medium tracking-wide text-zinc-500">
        {peaks ? 'WEB AUDIO WAVEFORM' : 'SCENE TIMELINE (CHƯA TẢI AUDIO)'}
      </div>
    </div>
  );
};
