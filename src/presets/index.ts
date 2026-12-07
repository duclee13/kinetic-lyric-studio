import demoOverlayRaw from '../../render-jobs/demo-overlay/script.json';
import demoAestheticRaw from '../../render-jobs/demo-aesthetic/script.json';
import demoSpotifyRaw from '../../render-jobs/demo-spotify/script.json';
import type { OverlayScript, RenderMode } from '../types/overlay';

export interface StudioPreset {
  id: string;
  jobName: string;
  label: string;
  badge: string;
  mode: RenderMode;
  description: string;
  script: OverlayScript;
}

export const STUDIO_PRESETS: StudioPreset[] = [
  {
    id: 'demo-overlay',
    jobName: 'demo-overlay',
    label: 'Mode 1: Overlay',
    badge: '1024×576 • 12 Cảnh',
    mode: 'overlay',
    description:
      'Nền đen #000000 tối ưu Screen/Lighten, hạt sao trôi ngược, 12 cảnh Ping-Pong, blink, thay chữ tại chỗ, wipe-ltr & câu kết #D1E8CE.',
    script: demoOverlayRaw as unknown as OverlayScript,
  },
  {
    id: 'demo-aesthetic',
    jobName: 'demo-aesthetic',
    label: 'Mode 2: Aesthetic',
    badge: '780×576 • 2 Pha',
    mode: 'aesthetic',
    description:
      'Pha 1 Rap Kinetic (glitch-wave, rgb-split, whip-blur) chuyển sang Pha 2 Khung kính bo góc + dual-layer + letter-shatter.',
    script: demoAestheticRaw as unknown as OverlayScript,
  },
  {
    id: 'demo-spotify',
    jobName: 'demo-spotify',
    label: 'Mode 3: Spotify',
    badge: '780×576 • Rain + Blur',
    mode: 'spotify',
    description:
      'Cuộn playlist 6 bài Việt, chọn bài xanh #1DB954 + Equalizer, tia chéo diagonal-slash, kính mờ giọt mưa & lyric 2 dòng Trắng/Đỏ glow.',
    script: demoSpotifyRaw as unknown as OverlayScript,
  },
];
