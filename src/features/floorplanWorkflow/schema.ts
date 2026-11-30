import { z } from 'zod';

const text = z.string().trim().min(1).max(600);
const short = z.string().trim().min(1).max(100);
const id = z.string().regex(/^[a-zA-Z0-9_-]{1,40}$/);
const notes = z.array(text).max(16);
export const styles = ['现代简约', '温暖原木', '奶油风', '现代轻奢', '新中式', '中古风'] as const;
export const AnalysisSchema = z.object({
  supported: z.boolean(), reason: text, summary: text,
  rooms: z.array(z.object({ id, name: short, position: text, walls: notes, doors: notes, windows: notes, uncertain: notes })).min(1).max(12),
  connections: z.array(z.object({ from: id, to: id, kind: z.enum(['open', 'door', 'unknown']), evidence: text })).max(40),
  uncertainties: notes,
}).superRefine((a, ctx) => {
  const ids = new Set(a.rooms.map(r => r.id));
  if (ids.size !== a.rooms.length || a.connections.some(c => !ids.has(c.from) || !ids.has(c.to) || c.from === c.to)) ctx.addIssue({ code: 'custom', message: '房间编号或空间连接不合法' });
});
export const DesignSchema = z.object({
  theme: short, concept: text,
  palette: z.array(z.object({ name: short, color: z.string().regex(/^#[0-9a-fA-F]{6}$/) })).min(3).max(5),
  floor: text, wall: text, lighting: text, furniture: text,
  spaces: z.array(z.object({
    id, name: short, roomIds: z.array(id).min(1).max(4), idea: text,
    camera: z.object({ position: text, lookAt: text, visibleElements: notes, hiddenElements: notes }),
  })).min(1).max(12),
});
const CheckSchema = z.object({ status: z.enum(['pass', 'fail', 'uncertain']), reason: text });
export const ReviewSchema = z.object({ visibleDescription: text, structure: CheckSchema, openings: CheckSchema, relations: CheckSchema, style: CheckSchema, correction: z.string().max(1600) });
export const ReportSchema = z.object({
  title: short, introduction: text, materialNotes: notes,
  spaces: z.array(z.object({ spaceId: id, description: text })).min(1).max(12),
  limitations: notes,
});
export type Analysis = z.infer<typeof AnalysisSchema>;
export type Design = z.infer<typeof DesignSchema>;
export type Review = z.infer<typeof ReviewSchema>;
export type Report = z.infer<typeof ReportSchema>;
export type Stage = 'analysis' | 'awaiting_analysis' | 'planning' | 'images' | 'review' | 'awaiting_review' | 'report' | 'complete' | 'failed';
export type SpaceResult = {
  spaceId: string; image?: string; status: 'generating' | 'reviewing' | 'pass' | 'fail' | 'uncertain' | 'error';
  attempts: number; review?: Review; error?: string; confirmed?: boolean;
};
export type WorkflowJob = {
  id: string; revision: number; createdAt: number; expiresAt: number; stage: Stage; message: string;
  style: typeof styles[number]; preferences: string; analysis?: Analysis; design?: Design;
  results: SpaceResult[]; report?: Report; acceptedIds: string[]; omittedNames: string[];
  error?: string; failedStage?: 'analysis' | 'planning' | 'report';
};
export function reviewStatus(review: Review): 'pass' | 'fail' | 'uncertain' {
  const checks = [review.structure, review.openings, review.relations, review.style];
  return checks.some(c => c.status === 'fail') ? 'fail' : checks.some(c => c.status === 'uncertain') ? 'uncertain' : 'pass';
}
export function validateDesign(analysis: Analysis, design: Design): Design {
  const all = analysis.rooms.map(r => r.id);
  const used = design.spaces.flatMap(s => s.roomIds);
  if (new Set(design.spaces.map(s => s.id)).size !== design.spaces.length || new Set(used).size !== used.length || used.length !== all.length || used.some(r => !all.includes(r))) throw new Error('设计规划未完整、唯一地覆盖识别空间，请重试规划。');
  for (const space of design.spaces) {
    const reached = new Set([space.roomIds[0]]);
    for (let n = 0; n < space.roomIds.length; n++) for (const c of analysis.connections) {
      if (c.kind === 'open' && space.roomIds.includes(c.from) && space.roomIds.includes(c.to)) {
        if (reached.has(c.from)) reached.add(c.to);
        if (reached.has(c.to)) reached.add(c.from);
      }
    }
    if (reached.size !== space.roomIds.length) throw new Error('设计规划把未确认开放连通的房间合并了，请重试规划。');
  }
  return design;
}

