import { preloadAllFonts } from './engine/fonts';
import { KineticRenderer, type RendererOptions } from './engine/renderer';
import type { OverlayScript } from './types/overlay';

export interface HeadlessInitOptions {
  transparentComposite?: boolean;
}

declare global {
  interface Window {
    __initOverlay: (
      script: OverlayScript,
      width: number,
      height: number,
      options?: HeadlessInitOptions
    ) => Promise<void>;
    __renderFrame: (frameIndex: number) => void;
  }
}

let activeRenderer: KineticRenderer | null = null;

window.__initOverlay = async (
  script: OverlayScript,
  width: number,
  height: number,
  options?: HeadlessInitOptions
): Promise<void> => {
  const canvas = document.getElementById('stage') as HTMLCanvasElement | null;
  if (!canvas) {
    throw new Error('Không tìm thấy phần tử <canvas id="stage"> trong render.html.');
  }

  canvas.width = width;
  canvas.height = height;
  canvas.style.width = `${width}px`;
  canvas.style.height = `${height}px`;

  await preloadAllFonts(10000);
  if (typeof document !== 'undefined' && 'fonts' in document) {
    await document.fonts.ready;
  }

  const rendererOpts: RendererOptions = {
    transparentComposite: Boolean(options?.transparentComposite),
  };

  activeRenderer = new KineticRenderer(canvas, script, width, height, rendererOpts);
  activeRenderer.renderFrame(0);
};

window.__renderFrame = (frameIndex: number): void => {
  if (!activeRenderer) {
    throw new Error('Chưa gọi window.__initOverlay trước khi gọi __renderFrame.');
  }
  activeRenderer.renderFrame(frameIndex);
};
