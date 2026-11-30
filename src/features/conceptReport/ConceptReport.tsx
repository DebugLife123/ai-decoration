import { useEffect, useState } from 'react';
import type { ConceptDocument, ReportInput } from './document';
import { prepareDocument, slideSvg, exportConceptPdf, exportConceptPpt } from './export';
import './ConceptReport.css';

export default function ConceptReport({ onBack, onRepairPlan, ...input }: ReportInput & { onBack: () => void; onRepairPlan?: () => Promise<void> }) {
  const [state, setState] = useState<{ doc?: ConceptDocument; error?: string }>({});
  const [busy, setBusy] = useState<'ppt' | 'pdf' | null>(null);
  const [repairing, setRepairing] = useState(false);
  const [retry, setRetry] = useState(0);
  const [error, setError] = useState('');
  const { projectName, floorPlan, rooms, selectedRooms, results, style } = input;
  useEffect(() => {
    let cancelled = false; setState({});
    prepareDocument({ projectName, floorPlan, rooms, selectedRooms, results, style }).then(doc => { if (!cancelled) setState({ doc }); }).catch(e => { if (!cancelled) setState({ error: e instanceof Error ? e.message : '汇报准备失败' }); });
    return () => { cancelled = true; };
  }, [projectName, floorPlan, rooms, selectedRooms, results, style, retry]);
  const doc = state.doc;
  async function download(type: 'ppt' | 'pdf') {
    if (!doc || busy) return;
    setBusy(type); setError('');
    try { await (type === 'ppt' ? exportConceptPpt(doc) : exportConceptPdf(doc)); }
    catch (e) { setError(e instanceof Error ? e.message : '导出失败，请重试。'); }
    finally { setBusy(null); }
  }
  async function repairPlan() {
    if (!onRepairPlan || repairing || busy) return;
    setRepairing(true); setError('');
    try { await onRepairPlan(); }
    catch (e) { setError(e instanceof Error ? e.message : '平面标注补全失败，请重试。'); }
    finally { setRepairing(false); }
  }
  return <section className="concept-report whole-home-report" aria-label="精选空间概念汇报">
    <header className="concept-toolbar"><button onClick={onBack} disabled={!!busy || repairing}>返回工作台</button>
      <strong>{projectName}</strong><span>{doc ? `${doc.slides.length} 页 · ${doc.complete ? '本次范围已完成' : '部分空间汇报'}` : '正在准备汇报'}</span>
      <button disabled={!doc || !!busy || repairing} onClick={() => void download('ppt')}>{busy === 'ppt' ? '正在导出…' : '导出 PPT'}</button>
      <button disabled={!doc || !!busy || repairing} onClick={() => void download('pdf')}>{busy === 'pdf' ? '正在导出…' : '导出 PDF'}</button>
    </header>
    {state.error ? <div className="concept-notice" role="alert">{state.error}<button onClick={() => setRetry(n => n + 1)}>重新加载素材</button></div> : !doc ? <p className="concept-notice" role="status">正在准备图纸与效果图，不会重新调用生图模型。</p> : <>
      <div className="concept-notice"><h1>{doc.complete ? '精选空间概念方案' : '部分空间概念方案'}</h1><p>本次生成：{selectedRooms.join('、')}。其他空间仅作平面与功能说明，不代表已生成效果图。</p>
        {!!doc.missing.length && <p role="status">尚未生成图片：{doc.missing.join('、')}。当前展示已返回的效果图，可返回工作台补生成。</p>}
        {!!doc.warnings.length && <details><summary>查看自动复核意见（不影响浏览与导出）</summary>{doc.warnings.map((warning, i) => <p key={i}>{warning}</p>)}</details>}
      </div>
      {doc.planAnnotation && (!!doc.planAnnotation.missingRooms.length || !doc.planAnnotation.routeCount) && <div className="concept-notice concept-plan-status" role="status">
        <strong>平面标注：{doc.planAnnotation.zoneCount} 个区域 · {doc.planAnnotation.routeCount} 条动线</strong>
        <p>{doc.planAnnotation.missingRooms.length ? `缺少位置坐标：${doc.planAnnotation.missingRooms.join('、')}。这些区域尚未上色。` : '区域已上色；部分门洞或通路无法可靠定位，暂不绘制穿墙箭头。'}</p>
        <p>可单独补充平面定位（1 积分），不会重新生成效果图。模糊图纸仍可能无法定位。</p>
        {onRepairPlan && <button disabled={repairing || !!busy} onClick={() => void repairPlan()}>{repairing ? '正在补充平面标注…' : '补充分区与动线（1 积分）'}</button>}
      </div>}
      <nav className="concept-chapters" aria-label="汇报章节">{doc.slides.map((s, i) => <a key={i} href={`#concept-page-${i + 1}`}>{String(i + 1).padStart(2, '0')} {s.title || '封面'}</a>)}</nav>
      <div className="concept-pages">{doc.slides.map((slide, i) => <article key={i} id={`concept-page-${i + 1}`} aria-label={`第${i + 1}页 ${slide.title || '封面'}`}>
        <img src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(slideSvg(slide))}`} alt={`${projectName} · ${slide.title || '封面'}。概念示意，非施工依据`} width="1600" height="900" />
        <details><summary>本页文字与说明</summary>{slide.elements.filter(e => e.kind === 'text').map((e, j) => e.kind === 'text' && <p key={j}>{e.text}</p>)}</details>
      </article>)}</div>
    </>}
    {error && <p className="concept-notice" role="alert">{error}</p>}
  </section>;
}
