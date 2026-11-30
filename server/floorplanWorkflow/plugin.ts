import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Plugin } from 'vite';
import { z } from 'zod';
import { styles } from '../../src/features/floorplanWorkflow/schema.ts';
import { databaseCredits } from '../databaseCredits.ts';
import { createModels, imageMime } from './models.ts';
import { WorkflowEngine, WorkflowError, safeError, type Charge } from './engine.ts';

const StartSchema = z.object({ image: z.string().max(17_000_000), style: z.enum(styles), preferences: z.string().trim().max(1200).default('') });
const ActionSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('continue'), confirmed: z.literal(true), labels: z.record(z.string().max(40), z.string().trim().min(1).max(60)), notes: z.string().trim().max(1200) }),
  z.object({ action: z.literal('confirm'), acceptedIds: z.array(z.string().max(40)).min(1).max(12) }),
  z.object({ action: z.literal('retry') }),
]);
async function readJson(req: IncomingMessage) {
  if (!req.headers['content-type']?.startsWith('application/json')) throw new WorkflowError(415, '请使用 JSON 请求。');
  let size = 0; const chunks: Buffer[] = [];
  for await (const part of req) { const chunk = Buffer.from(part); size += chunk.length; if (size > 18_000_000) throw new WorkflowError(413, '上传图片过大。'); chunks.push(chunk); }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new WorkflowError(400, '请求内容不是有效 JSON。'); }
}
function send(res: ServerResponse, status: number, data: unknown) { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(data)); }
export function createFloorplanWorkflowPlugin(env: Record<string, string>): Plugin {
  const timeout = (name: string, fallback: number) => { const n = Number(env[name]); return Number.isFinite(n) && n >= 10000 && n <= 600000 ? n : fallback; };
  const configured = Boolean(env.CODEX2API_API_KEY || env.AI_API_KEY);
  const models = createModels({ baseUrl: env.AI_BASE_URL || 'https://www.codex2api.com', apiPrefix: env.AI_WORKFLOW_API_PREFIX, apiKey: env.CODEX2API_API_KEY || env.AI_API_KEY || '', imageApiKey: env.AI_IMAGE_API_KEY, visionModel: env.AI_VISION_MODEL || 'gpt-6.1-sol', textModel: env.AI_TEXT_MODEL || env.AI_VISION_MODEL || 'gpt-6.1-sol', imageModel: env.AI_IMAGE_MODEL || 'gpt-image-2.6', textTimeout: timeout('AI_ANALYSIS_TIMEOUT_MS', 120000), imageTimeout: timeout('AI_IMAGE_TIMEOUT_MS', 180000) });
  const engine = new WorkflowEngine(models), wallet = databaseCredits(env);
  async function handle(req: IncomingMessage, res: ServerResponse, next: () => void) {
    const url = new URL(req.url || '/', 'http://localhost');
    if (!url.pathname.startsWith('/api/floorplan-workflow/')) return next();
    try {
      const identity = await wallet.resolveIdentity(req);
      if (!identity) return send(res, 401, { error: '请先登录个人账号后使用户型识别生成。' });
      if (url.pathname === '/api/floorplan-workflow/config' && req.method === 'GET') return send(res, 200, { configured, analysisCredits: 1, imageCredits: 1, maxRegenerations: 1 });
      if (!configured) throw new WorkflowError(503, 'AI 服务尚未配置，请在服务端 .env 中填写模型密钥。');
      if (url.pathname === '/api/floorplan-workflow/jobs' && req.method === 'POST') {
        const body = StartSchema.parse(await readJson(req));
        try { imageMime(body.image); } catch (error) { throw new WorkflowError(400, safeError(error)); }
        const charge: Charge = async (amount, label, operation) => {
          const hold = await wallet.holdCredits(identity, amount, label);
          if (!hold.ok) throw new Error(`积分不足，本次调用需要 ${amount} 积分。`);
          try { const result = await operation(); await wallet.settleHold(hold.holdId, amount); return result; }
          catch (error) { await wallet.refundHold(hold.holdId); throw error; }
        };
        return send(res, 202, engine.start(identity.userId, body.image, body.style, body.preferences, charge));
      }
      const match = /^\/api\/floorplan-workflow\/jobs\/([a-f0-9-]{36})(\/action)?$/.exec(url.pathname);
      if (!match) throw new WorkflowError(404, '接口不存在。');
      const job = engine.get(match[1], identity.userId);
      if (req.method === 'GET' && !match[2]) {
        if (url.searchParams.get('revision') === String(job.revision)) { res.writeHead(204, { 'Cache-Control': 'no-store' }); return res.end(); }
        return send(res, 200, job);
      }
      if (req.method === 'POST' && match[2]) {
        const body = ActionSchema.parse(await readJson(req));
        const result = body.action === 'continue' ? engine.continue(job.id, identity.userId, body.labels, body.notes) : body.action === 'confirm' ? engine.confirm(job.id, identity.userId, body.acceptedIds) : engine.retry(job.id, identity.userId);
        return send(res, 202, result);
      }
      throw new WorkflowError(405, '请求方法不支持。');
    } catch (error) {
      const status = error instanceof WorkflowError ? error.status : error instanceof z.ZodError ? 400 : 503;
      send(res, status, { error: error instanceof z.ZodError ? '提交参数无效，请检查图片、风格和确认内容。' : safeError(error) });
    }
  }
  const install = (server: { middlewares: { use: (fn: typeof handle) => void } }) => { server.middlewares.use(handle); };
  return { name: 'floorplan-recognition-workflow', configureServer: install, configurePreviewServer: install };
}


