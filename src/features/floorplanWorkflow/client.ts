import localforage from 'localforage';
import { sessionAuthorizationHeaders } from '../../services/authSession';
import type { WorkflowJob } from './schema';

export type SavedWorkflow = { job: WorkflowJob; image: string; filename: string };
const archive = localforage.createInstance({ name: 'floorplan-recognition-workflow' });
export async function workflowRequest<T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T | null> {
  const response = await fetch(`/api/floorplan-workflow/${path}`, {
    method: body ? 'POST' : 'GET', headers: { ...sessionAuthorizationHeaders(), ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined, signal: signal || AbortSignal.timeout(30000),
  });
  if (response.status === 204) return null;
  const payload = await response.json().catch(() => null);
  if (!response.ok) throw Object.assign(new Error(payload?.error || '服务连接失败，请稍后重试。'), { status: response.status });
  if (!payload) throw new Error('服务未返回有效结果。');
  return payload as T;
}
export const saveWorkflow = (owner: string, saved: SavedWorkflow) => archive.setItem(owner, saved);
export const loadWorkflow = (owner: string) => archive.getItem<SavedWorkflow>(owner);
export const clearWorkflow = (owner: string) => archive.removeItem(owner);
export async function prepareFloorplan(file: File): Promise<string> {
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) throw new Error('请选择 PNG、JPG 或 WebP 图片。');
  if (file.size > 12 * 1024 * 1024) throw new Error('图片不能超过 12 MB。');
  const bitmap = await createImageBitmap(file).catch(() => { throw new Error('图片无法读取，请重新导出后上传。'); });
  try {
    if (Math.min(bitmap.width, bitmap.height) < 400) throw new Error('图片分辨率过低，请上传短边至少 400 像素的清晰图纸。');
    if (bitmap.width * bitmap.height > 60_000_000) throw new Error('图片尺寸过大，请先缩小至 6000 像素以内。');
    const ratio = Math.min(1, 2560 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas'); canvas.width = Math.round(bitmap.width * ratio); canvas.height = Math.round(bitmap.height * ratio);
    const context = canvas.getContext('2d'); if (!context) throw new Error('浏览器无法处理图片。');
    context.fillStyle = '#ffffff'; context.fillRect(0, 0, canvas.width, canvas.height); context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', 0.94);
  } finally { bitmap.close(); }
}
