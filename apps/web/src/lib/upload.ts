import type { FileInfo } from '@dohub/shared';
import { ApiError, publicConfig } from './api';

const THUMB = 360;

/** A small JPEG of an image, made in the browser (the server has no image tools). */
async function makeThumb(file: File): Promise<{ blob: Blob; width: number; height: number } | null> {
  if (!/^image\/(png|jpe?g|gif|webp|avif|bmp)$/i.test(file.type)) return null;
  try {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, THUMB / Math.max(bmp.width, bmp.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bmp.width * scale));
    canvas.height = Math.max(1, Math.round(bmp.height * scale));
    const g = canvas.getContext('2d')!;
    g.fillStyle = '#fff';
    g.fillRect(0, 0, canvas.width, canvas.height);
    g.drawImage(bmp, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', 0.82));
    const out = blob ? { blob, width: bmp.width, height: bmp.height } : null;
    bmp.close();
    return out;
  } catch {
    return null;
  }
}

/** Uploads one file to an item or a comment; `progress` gets 0..1. */
export async function uploadFile(target: { itemId: number } | { commentId: number }, file: File, progress?: (p: number) => void): Promise<FileInfo> {
  const { maxUploadBytes } = await publicConfig();
  if (file.size > maxUploadBytes) throw new ApiError(413, 'too_large');
  const thumb = await makeThumb(file);
  const form = new FormData();
  if ('itemId' in target) form.append('itemId', String(target.itemId));
  else form.append('commentId', String(target.commentId));
  if (thumb) { form.append('width', String(thumb.width)); form.append('height', String(thumb.height)); }
  form.append('file', file, file.name);
  if (thumb) form.append('thumb', thumb.blob, 'thumb.jpg');
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/files');
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) progress?.(e.loaded / e.total); };
    xhr.onload = () => {
      let data: { file?: FileInfo; error?: string } = {};
      try { data = JSON.parse(xhr.responseText); } catch { /* ignore */ }
      if (xhr.status >= 200 && xhr.status < 300 && data.file) resolve(data.file);
      else reject(new ApiError(xhr.status, data.error ?? 'generic'));
    };
    xhr.onerror = () => reject(new ApiError(0, 'network'));
    xhr.send(form);
  });
}
