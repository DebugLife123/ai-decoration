import { editRoomImage, toSupportedImageDataUrl } from '../services/aiClient';

function decode(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const im = new Image();
    im.onload = () => resolve(im);
    im.onerror = () => reject(new Error('无法读取编辑图片。'));
    im.src = src;
  });
}
// Do not trust provider inpainting to leave unselected pixels unchanged.
export async function generateLocalEdit(
  base: string,
  mask: string | undefined,
  instruction: string,
  roomName: string,
  style: string,
) {
  if (!mask) throw new Error('请先圈选或涂抹需要修改的区域。');
  const result = await editRoomImage({ image: base, mask, instruction, roomName, style });
  const [original, selection, edited] = await Promise.all([
    decode(base),
    decode(mask),
    toSupportedImageDataUrl(result.imageUrl).then(decode),
  ]);
  const canvas = document.createElement('canvas');
  canvas.width = original.naturalWidth;
  canvas.height = original.naturalHeight;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('当前浏览器无法合成修改区域。');
  if (edited.naturalWidth * canvas.height !== edited.naturalHeight * canvas.width)
    throw new Error('修改结果画幅与原图不符，原图未变更。');
  ctx.drawImage(original, 0, 0);
  ctx.globalCompositeOperation = 'destination-in';
  ctx.drawImage(selection, 0, 0);
  ctx.globalCompositeOperation = 'destination-over';
  ctx.drawImage(edited, 0, 0, canvas.width, canvas.height);
  return { ...result, imageUrl: canvas.toDataURL('image/png') };
}
