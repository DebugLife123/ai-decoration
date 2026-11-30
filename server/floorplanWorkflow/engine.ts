import { randomUUID } from 'node:crypto';
import { AnalysisSchema, DesignSchema, ReportSchema, ReviewSchema, reviewStatus, validateDesign, type WorkflowJob, type SpaceResult } from '../../src/features/floorplanWorkflow/schema.ts';
import type { WorkflowModels } from './models.ts';

export type Charge = <T>(units: number, label: string, operation: () => Promise<T>) => Promise<T>;
type Entry = { job: WorkflowJob; owner: string; image: string; busy: boolean; charge: Charge };
const HOUR = 3600_000;
export class WorkflowError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}
export function safeError(error: unknown): string {
  if (error instanceof Error && ['TimeoutError', 'AbortError'].includes(error.name)) return '模型请求超时。图片请求不会自动重发，以避免重复调用。';
  return error instanceof Error ? error.message.slice(0, 240) : '任务执行失败，请稍后重试。';
}
export class WorkflowEngine {
  private entries = new Map<string, Entry>();
  private running = 0;
  private models: WorkflowModels;
  constructor(models: WorkflowModels) { this.models = models; }
  private prune() {
    for (const [id, entry] of this.entries) if (!entry.busy && entry.job.expiresAt < Date.now()) this.entries.delete(id);
  }
  private entry(id: string, owner: string): Entry {
    this.prune();
    const entry = this.entries.get(id);
    if (!entry || entry.owner !== owner) throw new WorkflowError(404, '任务不存在或已过期，请重新上传户型图。');
    return entry;
  }
  get(id: string, owner: string): WorkflowJob { return structuredClone(this.entry(id, owner).job); }
  private update(entry: Entry, patch: Partial<WorkflowJob>) {
    Object.assign(entry.job, patch, { revision: entry.job.revision + 1, expiresAt: Date.now() + HOUR });
  }
  private launch(entry: Entry, stage: 'analysis' | 'planning' | 'report', operation: () => Promise<void>) {
    if (entry.busy) throw new WorkflowError(409, '任务正在执行，请勿重复提交。');
    if (this.running >= 2) throw new WorkflowError(429, '当前生成任务较多，请稍后重试。');
    entry.busy = true; this.running++;
    this.update(entry, { stage, error: undefined, failedStage: undefined });
    void operation().catch(error => this.update(entry, { stage: 'failed', failedStage: stage, error: safeError(error), message: '当前节点未完成，已保留前面的结果。' })).finally(() => { entry.busy = false; this.running--; });
  }
  start(owner: string, image: string, style: WorkflowJob['style'], preferences: string, charge: Charge): WorkflowJob {
    this.prune();
    if (this.running >= 2 || this.entries.size >= 12) throw new WorkflowError(429, '任务容量已满，请稍后重试。');
    if ([...this.entries.values()].some(e => e.owner === owner && e.busy)) throw new WorkflowError(409, '你已有任务正在执行，请先完成当前任务。');
    const job: WorkflowJob = { id: randomUUID(), revision: 0, createdAt: Date.now(), expiresAt: Date.now() + HOUR, stage: 'analysis', message: '正在识别房间、门窗、墙体和空间关系。', style, preferences, results: [], acceptedIds: [], omittedNames: [] };
    const entry = { owner, image, job, busy: false, charge }; this.entries.set(job.id, entry);
    this.launch(entry, 'analysis', () => this.analyze(entry)); return this.get(job.id, owner);
  }
  private async analyze(entry: Entry) {
    const analysis = AnalysisSchema.parse(await entry.charge(1, '户型识别生成：图纸分析', () => this.models.analyze(entry.image)));
    this.update(entry, { analysis, stage: 'awaiting_analysis', message: analysis.supported ? '识别完成，请核对空间与不确定项后继续。' : '这张图纸暂不适合生成，请更换清晰的单层住宅平面图。' });
  }
  continue(id: string, owner: string, labels: Record<string, string>, notes: string): WorkflowJob {
    const entry = this.entry(id, owner);
    if (entry.job.stage !== 'awaiting_analysis' || !entry.job.analysis?.supported) throw new WorkflowError(409, '当前任务尚不能进入设计规划。');
    if (this.running >= 2) throw new WorkflowError(429, '当前生成任务较多，请稍后重试。');
    const ids = entry.job.analysis.rooms.map(r => r.id);
    if (Object.keys(labels).some(id => !ids.includes(id))) throw new WorkflowError(400, '房间编号无效。');
    entry.job.analysis = AnalysisSchema.parse({ ...entry.job.analysis, rooms: entry.job.analysis.rooms.map(r => ({ ...r, name: labels[r.id] || r.name })) });
    entry.job.preferences = [entry.job.preferences, notes ? `用户核对说明：${notes}` : ''].filter(Boolean).join('\n');
    this.launch(entry, 'planning', () => this.planAndRender(entry)); return this.get(id, owner);
  }
  private async planAndRender(entry: Entry) {
    const job = entry.job;
    this.update(entry, { message: '正在制定全屋统一配色、材质和空间视角。' });
    const design = validateDesign(job.analysis!, DesignSchema.parse(await this.models.plan(job.analysis!, job.style, job.preferences)));
    this.update(entry, { design, results: [] });
    for (const space of design.spaces) {
      const result: SpaceResult = { spaceId: space.id, status: 'generating', attempts: 0 };
      job.results.push(result);
      for (let attempt = 0; attempt < 2; attempt++) {
        const correction = result.review ? [result.review.correction, ...[result.review.structure, result.review.openings, result.review.relations, result.review.style].filter(c => c.status === 'fail').map(c => c.reason)].join('；') : undefined;
        result.attempts++; result.status = 'generating';
        this.update(entry, { stage: 'images', message: `${attempt ? '正在纠正' : '正在生成'}${space.name}（${job.results.length}/${design.spaces.length}）。` });
        try {
          const image = await entry.charge(1, `户型识别生成：${space.name}${attempt ? '纠错' : ''}`, () => this.models.render(entry.image, job.analysis!, design, space, correction));
          result.image = image; result.review = undefined; result.error = undefined; result.status = 'reviewing';
        } catch (error) {
          result.error = safeError(error); result.status = result.image ? 'fail' : 'error';
          break;
        }
        this.update(entry, { stage: 'review', message: `正在对照原图检查${space.name}的结构、门窗和风格。` });
        try {
          result.review = ReviewSchema.parse(await this.models.review(entry.image, result.image!, job.analysis!, design, space));
          result.status = reviewStatus(result.review);
        } catch (error) { result.status = 'uncertain'; result.error = `复核未完成：${safeError(error)}`; }
        this.update(entry, {});
        if (result.status !== 'fail') break;
      }
      this.update(entry, {});
    }
    if (job.results.every(r => r.status === 'pass')) {
      job.acceptedIds = job.results.map(r => r.spaceId);
      await this.writeReport(entry);
    } else this.update(entry, { stage: 'awaiting_review', message: '部分效果图需要确认。明确错误或生成失败的空间将从报告中排除。' });
  }
  confirm(id: string, owner: string, acceptedIds: string[]): WorkflowJob {
    const entry = this.entry(id, owner), job = entry.job;
    if (job.stage !== 'awaiting_review') throw new WorkflowError(409, '当前任务不在效果图确认阶段。');
    const allowed = job.results.filter(r => r.image && ['pass', 'uncertain'].includes(r.status));
    if (!acceptedIds.length || new Set(acceptedIds).size !== acceptedIds.length || acceptedIds.some(id => !allowed.some(r => r.spaceId === id))) throw new WorkflowError(400, '请选择至少一个通过检查或经你确认的空间。明确错误的图片不能进入报告。');
    if (this.running >= 2) throw new WorkflowError(429, '当前生成任务较多，请稍后重试。');
    job.acceptedIds = acceptedIds;
    for (const result of job.results) result.confirmed = acceptedIds.includes(result.spaceId) && result.status === 'uncertain';
    job.omittedNames = job.design!.spaces.filter(s => !acceptedIds.includes(s.id)).map(s => s.name);
    this.launch(entry, 'report', () => this.writeReport(entry)); return this.get(id, owner);
  }
  private async writeReport(entry: Entry) {
    this.update(entry, { stage: 'report', message: '正在生成设计说明、材质搭配和空间介绍。' });
    try {
      const job = entry.job;
      const accepted = job.results.filter(r => job.acceptedIds.includes(r.spaceId));
      const report = ReportSchema.parse(await this.models.report(job.analysis!, job.design!, accepted, job.omittedNames));
      const ids = report.spaces.map(s => s.spaceId);
      if (new Set(ids).size !== ids.length || ids.length !== job.acceptedIds.length || ids.some(id => !job.acceptedIds.includes(id))) throw new Error('汇报文案与实际交付空间不一致，请重试汇报节点。');
      this.update(entry, { report, stage: 'complete', message: job.omittedNames.length ? '部分空间方案已完成，可下载汇报文件。' : '全屋装修汇报方案已完成。' });
    } catch (error) { this.update(entry, { stage: 'failed', failedStage: 'report', error: safeError(error), message: '汇报生成失败，效果图已保留，可单独重试文案。' }); }
  }
  retry(id: string, owner: string): WorkflowJob {
    const entry = this.entry(id, owner), stage = entry.job.failedStage;
    if (entry.job.stage !== 'failed' || !stage) throw new WorkflowError(409, '当前节点不支持重试。');
    this.launch(entry, stage, () => stage === 'analysis' ? this.analyze(entry) : stage === 'planning' ? this.planAndRender(entry) : this.writeReport(entry));
    return this.get(id, owner);
  }
}
