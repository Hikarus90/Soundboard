import { VALIDATION_LIMITS } from '../types/soundboard';

function canvasToBoundedDataUrl(canvas: HTMLCanvasElement): string {
  const mimeCandidates: { mime: 'image/webp' | 'image/jpeg'; qualities: number[] }[] = [
    { mime: 'image/webp', qualities: [0.84, 0.72, 0.56, 0.4] },
    { mime: 'image/jpeg', qualities: [0.82, 0.68, 0.52, 0.36] },
  ];

  for (const { mime, qualities } of mimeCandidates) {
    for (const q of qualities) {
      const url = canvas.toDataURL(mime, q);
      if (
        VALIDATION_LIMITS.PAD_IMAGE_DATA_URL_REGEX.test(url) &&
        url.length <= VALIDATION_LIMITS.PAD_IMAGE_DATA_URL_MAX
      ) {
        return url;
      }
    }
  }

  throw new Error('Immagine troppo pesante anche dopo la compressione. Prova un’altra foto.');
}

function drawCoverSquare(img: HTMLImageElement, size = 192): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas 2D non supportato dal browser.');
  }

  const w = img.naturalWidth || img.width || size;
  const h = img.naturalHeight || img.height || size;
  const side = Math.min(w, h);
  const sx = Math.max(0, (w - side) / 2);
  const sy = Math.max(0, (h - side) / 2);

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, sx, sy, side, side, 0, 0, size, size);
  return canvas;
}

function loadImageFromSrc(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Impossibile leggere questa immagine.'));
    img.src = src;
  });
}

export async function compressImageFileToDataUrl(file: File): Promise<string> {
  if (!file.type.startsWith('image/')) {
    throw new Error('Seleziona un file immagine valido (PNG, JPG, WebP o GIF).');
  }
  if (file.size > 15 * 1024 * 1024) {
    throw new Error('L’immagine supera i 15 MB massimi consentiti.');
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await loadImageFromSrc(objectUrl);
    const canvas = drawCoverSquare(img, 192);
    return canvasToBoundedDataUrl(canvas);
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export async function compressImageUrlToDataUrl(url: string): Promise<string> {
  const img = await loadImageFromSrc(url);
  const canvas = drawCoverSquare(img, 192);
  return canvasToBoundedDataUrl(canvas);
}

export const QUICK_PAD_EMOJIS = [
  '🔥',
  '💀',
  '😂',
  '🚨',
  '💥',
  '👏',
  '🤡',
  '🎉',
  '⚡',
  '😈',
  '🥁',
  '🔊',
] as const;
