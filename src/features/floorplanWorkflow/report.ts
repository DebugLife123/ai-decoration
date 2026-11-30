import type { WorkflowJob } from './schema';

export type ReportPage = { title: string; subtitle: string; body: string; image?: string; palette?: { name: string; color: string }[] };
const split = (text: string) => {
  const lines: string[] = [];
  for (const paragraph of text.split('\n')) {
    const chars = Array.from(paragraph);
    if (!chars.length) lines.push('');
    for (let i = 0; i < chars.length; i += 24) lines.push(chars.slice(i, i + 24).join(''));
  }
  const chunks: string[] = [];
  for (let i = 0; i < lines.length; i += 16) chunks.push(lines.slice(i, i + 16).join('\n'));
  return chunks;
};
export function buildReportPages(job: WorkflowJob, original: string): ReportPage[] {
  if (job.stage !== 'complete' || !job.report || !job.design || !job.analysis) throw new Error('汇报尚未生成完成。');
  const pages: ReportPage[] = [];
  const { report, design, analysis } = job;
  const accepted = job.results.filter(r => job.acceptedIds.includes(r.spaceId));
  const add = (title: string, subtitle: string, body: string, image = original, palette?: ReportPage['palette']) => {
    split(body).forEach((part, index) => pages.push({ title: title + (index ? ` · 续 ${index}` : ''), subtitle, body: part, image, palette }));
  };
  add(job.omittedNames.length ? '装修设计方案 · 部分空间' : '全屋装修设计方案', `${job.style} / ${report.title}`, report.introduction, accepted[0]?.image);
  add('原始户型与空间关系', '01 / 户型分析', [analysis.summary, ...analysis.rooms.map(r => `${r.name}：${r.position}`), ...analysis.connections.map(c => `${analysis.rooms.find(r => r.id === c.from)?.name} → ${analysis.rooms.find(r => r.id === c.to)?.name}：${c.kind === 'open' ? '开放连通' : c.kind === 'door' ? '通过门连接' : '连接待确认'}`)].join('\n'));
  add(design.theme, '02 / 全屋统一设计规范', `${design.concept}\n地板：${design.floor}\n墙面：${design.wall}\n灯光：${design.lighting}\n家具：${design.furniture}`, accepted[0]?.image, design.palette);
  for (const result of accepted) {
    const space = design.spaces.find(s => s.id === result.spaceId)!;
    const description = report.spaces.find(s => s.spaceId === result.spaceId)!.description;
    add(space.name, `03 / 空间设计 · ${result.confirmed ? '经用户确认，AI复核未能可靠判断' : 'AI复核通过'}`, `${description}\n视角位置：${space.camera.position}\n朝向：${space.camera.lookAt}`, result.image);
  }
  add('材质与搭配建议', '04 / 材料表达', report.materialNotes.length ? report.materialNotes.join('\n') : `${design.floor}\n${design.wall}\n${design.furniture}`, accepted[0]?.image, design.palette);
  const uncertainties = [...analysis.uncertainties, ...analysis.rooms.flatMap(r => r.uncertain.map(u => `${r.name}：${u}`))];
  const confirmed = accepted.filter(r => r.confirmed).map(r => design.spaces.find(s => s.id === r.spaceId)!.name);
  add('交付范围与待确认事项', '05 / 使用说明', [
    '本方案用于装修风格及空间意向沟通，不能代替现场测量和施工图。',
    `已交付：${accepted.map(r => design.spaces.find(s => s.id === r.spaceId)!.name).join('、')}。`,
    ...(job.omittedNames.length ? [`未交付空间：${job.omittedNames.join('、')}。本文件不是完整全屋交付。`] : []),
    ...(confirmed.length ? [`用户确认采用、AI未能可靠判断：${confirmed.join('、')}。`] : []),
    ...uncertainties, ...report.limitations,
  ].join('\n'));
  return pages;
}
async function loadImage(source: string): Promise<HTMLImageElement> {
  const image = new Image(); image.src = source; await image.decode(); return image;
}
export async function renderReportPage(page: ReportPage, index: number, total: number): Promise<HTMLCanvasElement> {
  const canvas = document.createElement('canvas'); canvas.width = 1920; canvas.height = 1080;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#FBFAFD'; ctx.fillRect(0, 0, 1920, 1080);
  const text = (value: string, x: number, y: number, width: number, font: number, color = '#322E3D', lineHeight = font * 1.65) => {
    ctx.fillStyle = color; ctx.font = `${font}px "Microsoft YaHei", "PingFang SC", sans-serif`;
    for (const paragraph of value.split('\n')) {
      let line = '';
      for (const char of paragraph) {
        if (ctx.measureText(line + char).width > width) { ctx.fillText(line, x, y); y += lineHeight; line = ''; }
        line += char;
      }
      ctx.fillText(line, x, y); y += lineHeight;
    }
    return y;
  };
  text(page.subtitle, 72, 66, 1750, Math.min(24, Math.floor(1750 / Math.max(1, Array.from(page.subtitle).length))), '#6A5AD4');
  text(page.title, 72, 133, 1776, Math.min(44, Math.floor(1776 / Math.max(1, Array.from(page.title).length))));
  ctx.fillStyle = '#F0EDF5'; ctx.fillRect(72, 184, 1060, 790);
  if (page.image) { const image = await loadImage(page.image); const scale = Math.min(1060 / image.width, 790 / image.height); const w = image.width * scale, h = image.height * scale; ctx.drawImage(image, 72 + (1060-w)/2, 184+(790-h)/2, w, h); }
  let start = 214;
  if (page.palette) {
    for (const [i, color] of page.palette.entries()) { ctx.fillStyle = color.color; ctx.fillRect(1190 + i*124, 186, 100, 45); text(color.name.slice(0, 5), 1190+i*124, 260, 115, 18); }
    start = 308;
  }
  text(page.body, 1190, start, 650, 25, '#322E3D', 39);
  text('简易装 · 户型识别生成 · 方案沟通', 72, 1034, 1600, 20, '#6F6A7C');
  text(`${index + 1} / ${total}`, 1730, 1034, 120, 20, '#6F6A7C');
  return canvas;
}
export async function exportWorkflow(job: WorkflowJob, original: string, format: 'pptx' | 'pdf') {
  const pages = buildReportPages(job, original);
  const filename = `装修方案-${job.style}-${job.id.slice(0, 8)}`;
  if (format === 'pdf') {
    const { jsPDF } = await import('jspdf');
    const pdf = new jsPDF({ orientation: 'landscape', unit: 'mm', format: [338.67, 190.5], compress: true });
    for (const [index, page] of pages.entries()) {
      if (index) pdf.addPage();
      const canvas = await renderReportPage(page, index, pages.length);
      pdf.addImage(canvas.toDataURL('image/jpeg', 0.94), 'JPEG', 0, 0, 338.67, 190.5);
    }
    pdf.setProperties({ title: '全屋装修设计方案', author: '简易装' }); pdf.save(`${filename}.pdf`); return;
  }
  const { default: PptxGenJS } = await import('pptxgenjs');
  const pptx = new PptxGenJS(); pptx.layout = 'LAYOUT_WIDE'; pptx.author = '简易装'; pptx.subject = '户型识别生成 · 装修汇报'; pptx.title = '装修设计方案'; pptx.theme = { headFontFace: 'Microsoft YaHei', bodyFontFace: 'Microsoft YaHei' };
  for (const [index, page] of pages.entries()) {
    const slide = pptx.addSlide(); slide.background = { color: 'FBFAFD' };
    const addText = (text: string, x: number, y: number, w: number, h: number, size: number, color = '322E3D') => slide.addText(text, { x, y, w, h, fontFace: 'Microsoft YaHei', fontSize: size, color, margin: 0, breakLine: false, valign: 'top', fit: 'shrink' });
    addText(page.subtitle, 0.5, 0.26, 12.3, 0.35, 12, '6A5AD4');
    addText(page.title, 0.5, 0.68, 12.3, 0.5, 24);
    slide.addShape(pptx.ShapeType.rect, { x: 0.5, y: 1.28, w: 7.36, h: 5.49, line: { color: 'F0EDF5' }, fill: { color: 'F0EDF5' } });
    if (page.image) {
      const image = await loadImage(page.image);
      let data = page.image;
      // PowerPoint image support varies by version; normalize WebP before packaging.
      if (data.startsWith('data:image/webp')) {
        const canvas = document.createElement('canvas'); canvas.width = image.width; canvas.height = image.height;
        canvas.getContext('2d')!.drawImage(image, 0, 0); data = canvas.toDataURL('image/png');
      }
      slide.addImage({ data, ...pptxgenContain(image.width, image.height, 0.5, 1.28, 7.36, 5.49) });
    }
    let top = 1.42;
    if (page.palette) {
      page.palette.forEach((color, i) => { slide.addShape(pptx.ShapeType.rect, { x: 8.26 + i*0.86, y: 1.3, w: 0.69, h: 0.31, line: { color: color.color.slice(1) }, fill: { color: color.color.slice(1) } }); addText(color.name.slice(0, 5), 8.26+i*0.86, 1.7, 0.79, 0.25, 9); }); top = 2.12;
    }
    addText(page.body, 8.26, top, 4.51, 6.77-top, 13);
    addText('简易装 · 户型识别生成 · 方案沟通', 0.5, 7.12, 10, 0.22, 10, '6F6A7C');
    addText(`${index+1} / ${pages.length}`, 12, 7.12, 0.8, 0.22, 10, '6F6A7C');
  }
  await pptx.writeFile({ fileName: `${filename}.pptx` });
}
function pptxgenContain(width: number, height: number, x: number, y: number, w: number, h: number) {
  const ratio = Math.min(w / width, h / height), iw = width * ratio, ih = height * ratio;
  return { x: x+(w-iw)/2, y: y+(h-ih)/2, w: iw, h: ih };
}




