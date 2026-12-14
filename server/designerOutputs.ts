import type { Candidate, DesignerProject } from '../src/types/designerPlan.ts';

export const birdName = '全屋鸟瞰';
// Match the space itself (including location/number qualifiers), not a room that borders it.
export function isCirculation(name: string) {
  const n = name
    .trim()
    .replace(/[（(][^()（）]*[)）]/g, '')
    .replace(/[\s_\-]/g, '');
  // Compound living spaces (e.g. 客厅及玄关) still deserve their own room view.
  const parts = n.split(/(?:与|及|兼|和|、|\/|＋|\+)/).filter(Boolean);
  const passage =
    /(?:走廊|走道|过道|过厅|回廊|玄关|门厅|入户区|交通厅)(?:区|区域|空间|通道)?[东西南北上下左右侧段一二三四五六七八九十\d]*$/;
  return (
    parts.length > 0 &&
    parts.every(
      (part) =>
        passage.test(part) ||
        /^(?:corridor|hallway|foyer|entry(?:way)?|entrance(?:hall)?)[\d]*$/i.test(part),
    )
  );
}
export type OutputEdit = { subject: string; base: string; image: string; instruction: string };
export function finalOutputs(p: DesignerProject, edits: OutputEdit[] = []) {
  const finals = new Map<string, Candidate>();
  for (const c of p.candidates) {
    if (isCirculation(c.subject) || c.note === '等待复核') continue;
    if (c.subject === birdName) {
      if (!['decision', 'rooms', 'done', 'manual', 'approve'].includes(p.phase) && !p.approved)
        continue;
    } else if (c.status === 'fail' && c.attempt < 2) continue;
    finals.set(c.subject, c);
  }
  if (p.manualReview && finals.has(birdName))
    finals.set(birdName, {
      ...finals.get(birdName)!,
      image: p.manualReview.image,
      note: p.manualReview.note,
      adopted: true,
    });
  for (const edit of edits) {
    const current = finals.get(edit.subject);
    if (current?.image === edit.base)
      finals.set(edit.subject, {
        ...current,
        image: edit.image,
        note: edit.instruction,
        adopted: true,
      });
  }
  return [...finals.values()];
}
