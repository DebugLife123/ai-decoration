import { readAuthSession } from './authSession';

// Only immutable image IDs from designer projects; never place private images in persistent storage.
const blobs = new Map<string, Blob>();
const pending = new Map<string, Promise<Blob>>();
let session = '', bytes = 0;
const budget = 64 * 1024 * 1024;
export function readDesignerImage(path: string): Promise<Blob> {
  const token = readAuthSession()?.accessToken || '';
  if (session !== token) { blobs.clear(); pending.clear(); bytes = 0; session = token; }
  if (!token) return Promise.reject(new Error('请先登录后再查看图片。'));
  const hit = blobs.get(path);
  if (hit) { blobs.delete(path); blobs.set(path, hit); return Promise.resolve(hit); }
  const existing = pending.get(path);
  if (existing) return existing;
  const task = (async () => {
    const response = await fetch(path, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(45000) });
    if (!response.ok) throw new Error(`图片读取失败（${response.status}）`);
    const blob = await response.blob();
    if (!blob.type.startsWith('image/') || !blob.size) throw new Error('不是有效的图片');
    if (session === token && blob.size <= budget) {
      blobs.set(path, blob); bytes += blob.size;
      while (bytes > budget) {
        const oldest = blobs.keys().next().value!;
        bytes -= blobs.get(oldest)!.size; blobs.delete(oldest);
      }
    }
    return blob;
  })();
  pending.set(path, task);
  void task.finally(() => { if (pending.get(path) === task) pending.delete(path); }).catch(() => {});
  return task;
}
