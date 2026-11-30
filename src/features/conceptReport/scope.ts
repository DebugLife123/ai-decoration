import type { IdentifiedRoom } from '../../services/aiClient';

export function roomKind(name: string): 'bedroom' | 'public' | 'other' {
  if (/卧|主人房|老人房|儿童房|客房|bedroom/i.test(name)) return 'bedroom';
  if (/客厅|起居|餐厅|客餐|living|dining/i.test(name)) return 'public';
  return 'other';
}
/** Select existing rooms only: never merge rooms or invent a connecting opening. */
export function defaultRenderRooms(rooms: Pick<IdentifiedRoom, 'name' | 'status'>[]): string[] {
  const known = rooms.filter(r => r.status !== 'unknown');
  const living = known.find(r => /客餐|客厅|起居|living/i.test(r.name)) || known.find(r => roomKind(r.name) === 'public');
  return [...new Set([...(living ? [living.name] : []), ...known.filter(r => roomKind(r.name) === 'bedroom').map(r => r.name)])];
}
export function validProjectName(value: string): string {
  const name = value.trim();
  if (!name) throw new Error('请填写项目名称，名称将用于汇报首页。');
  if (name.length > 60) throw new Error('项目名称不能超过60个字符。');
  return name;
}
export function safeReportFilename(name: string): string {
  return (name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/[. ]+$/g, '').slice(0, 70) || '概念方案') + '_概念汇报';
}
