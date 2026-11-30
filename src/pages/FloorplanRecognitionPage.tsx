import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowRight, Check, CheckCircle2, ChevronRight, Download, FileImage, FileText, ImagePlus, LoaderCircle, RotateCcw, ScanLine, ShieldCheck, Upload, X } from 'lucide-react';
import { useAppStore } from '../stores/appStore';
import { styles, type WorkflowJob, type SpaceResult } from '../features/floorplanWorkflow/schema';
import { clearWorkflow, loadWorkflow, prepareFloorplan, saveWorkflow, workflowRequest } from '../features/floorplanWorkflow/client';
import { exportWorkflow } from '../features/floorplanWorkflow/report';
import './FloorplanRecognitionPage.css';

const steps = [
  { title: '户型图分析', detail: '识别空间与结构', icon: ScanLine },
  { title: '装修设计规划', detail: '统一全屋设计语言', icon: FileText },
  { title: '分空间效果图', detail: '按原图关系表达', icon: ImagePlus },
  { title: '效果图复核', detail: '对照原图逐项复核', icon: ShieldCheck },
  { title: '装修汇报方案', detail: '整理方案并导出', icon: Download },
];
const styleColors = ['#d8d2c8', '#b69a76', '#eadbc7', '#9b9b90', '#766650', '#b97047'];
const stageIndex = (job: WorkflowJob | null) => {
  const stage = job?.stage === 'failed' ? job.failedStage : job?.stage;
  return stage === 'planning' ? 1 : stage === 'images' ? 2 : stage === 'review' || stage === 'awaiting_review' ? 3 : stage === 'report' || stage === 'complete' ? 4 : 0;
};
const busyStage = (job: WorkflowJob | null) => Boolean(job && ['analysis', 'planning', 'images', 'review', 'report'].includes(job.stage));
const statusName = (result: SpaceResult) => ({ generating: '正在生成', reviewing: '正在复核', pass: 'AI 复核通过', fail: '发现明确问题', uncertain: '待你确认', error: '生成未完成' }[result.status]);

export default function FloorplanRecognitionPage() {
  const owner = useAppStore(s => s.authSession?.user.id) || '';
  const [job, setJob] = useState<WorkflowJob | null>(null);
  const [image, setImage] = useState('');
  const [filename, setFilename] = useState('');
  const [style, setStyle] = useState<WorkflowJob['style']>('现代简约');
  const [preferences, setPreferences] = useState('');
  const [notes, setNotes] = useState('');
  const [labels, setLabels] = useState<Record<string, string>>({});
  const [confirmedAnalysis, setConfirmedAnalysis] = useState(false);
  const [accepted, setAccepted] = useState<string[]>([]);
  const [pending, setPending] = useState('');
  const [error, setError] = useState('');
  const [storageError, setStorageError] = useState('');
  const [configured, setConfigured] = useState<boolean | null>(null);
  const [restoring, setRestoring] = useState(true);
  const [offline, setOffline] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [preview, setPreview] = useState<{ image: string; title: string } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const jobRef = useRef(job);
  const applyJob = useCallback((fresh: WorkflowJob) => {
    const previous = jobRef.current;
    jobRef.current = fresh; setJob(fresh);
    if (previous?.id !== fresh.id || previous?.stage !== fresh.stage) {
      if (fresh.stage === 'awaiting_analysis') setLabels(Object.fromEntries(fresh.analysis?.rooms.map(r => [r.id, r.name]) || []));
      if (fresh.stage === 'awaiting_review') setAccepted(fresh.results.filter(r => r.status === 'pass').map(r => r.spaceId));
    }
  }, []);
  const jobId = job?.id;
  const saveQueue = useRef(Promise.resolve());
  const active = busyStage(job), locked = active || Boolean(pending);

  useEffect(() => {
    let ignore = false;
    void workflowRequest<{ configured: boolean }>('config').then(config => { if (!ignore) setConfigured(Boolean(config?.configured)); }).catch(err => { if (!ignore) setError(err.message); });
    void loadWorkflow(owner).then(saved => {
      if (ignore || !saved) return;
      applyJob(saved.job); setImage(saved.image); setFilename(saved.filename); setStyle(saved.job.style);
      setLabels(Object.fromEntries(saved.job.analysis?.rooms.map(r => [r.id, r.name]) || []));
      if (saved.job.stage !== 'complete') void workflowRequest<WorkflowJob>(`jobs/${saved.job.id}`).then(fresh => { if (!ignore && fresh) applyJob(fresh); }).catch(err => { if (!ignore) { setError(err.message); setOffline(true); } });
    }).catch(() => { if (!ignore) setStorageError('无法读取浏览器存档。'); }).finally(() => { if (!ignore) setRestoring(false); });
    return () => { ignore = true; };
  }, [owner, applyJob]);

  useEffect(() => {
    if (!job || !image || !owner) return;
    saveQueue.current = saveQueue.current.catch(() => {}).then(async () => { await saveWorkflow(owner, { job, image, filename }); }).catch(() => setStorageError('本地存储空间不足，请及时下载汇报文件。'));
  }, [job, image, filename, owner]);

  useEffect(() => {
    if (!jobId || !active || offline) return;
    const controller = new AbortController(); let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const current = jobRef.current; if (!current || current.id !== jobId) return;
        const fresh = await workflowRequest<WorkflowJob>(`jobs/${jobId}?revision=${current.revision}`, undefined, AbortSignal.any([controller.signal, AbortSignal.timeout(20000)]));
        if (!controller.signal.aborted && fresh) { applyJob(fresh); setError(''); }
      } catch (err) {
        if (controller.signal.aborted) return;
        setError((err as Error).message);
        if ([401, 404].includes((err as { status?: number }).status || 0)) { setOffline(true); return; }
      }
      if (!controller.signal.aborted) timer = setTimeout(poll, 3000);
    };
    timer = setTimeout(poll, 1000);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [jobId, active, offline, applyJob]);

  useEffect(() => { if (preview) dialogRef.current?.showModal(); }, [preview]);

  const upload = useCallback(async (file?: File) => {
    if (!file || locked || job) return;
    setPending('upload'); setError('');
    try { setImage(await prepareFloorplan(file)); setFilename(file.name); } catch (err) { setError((err as Error).message); }
    finally { setPending(''); }
  }, [locked, job]);
  const submit = async (path: string, body: unknown) => {
    setPending('request'); setError('');
    try { const fresh = await workflowRequest<WorkflowJob>(path, body); if (fresh) { applyJob(fresh); setOffline(false); } }
    catch (err) { setError((err as Error).message); }
    finally { setPending(''); }
  };
  const reset = async () => {
    await saveQueue.current.catch(() => {}); await clearWorkflow(owner).catch(() => {});
    jobRef.current = null; setJob(null); setImage(''); setFilename(''); setError(''); setStorageError(''); setNotes(''); setConfirmedAnalysis(false); setAccepted([]); setOffline(false);
  };
  const download = async (format: 'pptx' | 'pdf') => {
    if (!job) return;
    setPending(format); setError('');
    try { await exportWorkflow(job, image, format); } catch (err) { setError(`导出失败：${(err as Error).message}`); } finally { setPending(''); }
  };
  const openImage = (src: string, title: string) => setPreview({ image: src, title });
  const step = stageIndex(job);

  return <div className="fpw-page">
    <div className="fpw-breadcrumb">AI 创作 <ChevronRight size={13} /> <span>户型识别生成</span></div>
    <header className="fpw-header">
      <div><span className="fpw-eyebrow">从一张户型图，开始家的设计</span><h1>户型识别生成<span className="fpw-beta">体验版</span></h1><p>读懂空间关系，统一全屋风格，让装修想法成为一份完整的汇报方案。</p></div>
      {job && <button className="fpw-button fpw-secondary" disabled={(locked && !offline) || Boolean(pending)} onClick={() => void reset()}><RotateCcw size={16} />新建方案</button>}
    </header>
    <ol className="fpw-steps" aria-label="方案生成进度">{steps.map((item, index) => {
      const Icon = item.icon; const done = job?.stage === 'complete' || index < step;
      return <li key={item.title} className={`${index === step ? 'is-current' : ''} ${done ? 'is-done' : ''}`} aria-current={index === step ? 'step' : undefined}><span className="fpw-step-icon">{done ? <Check size={18} /> : <Icon size={18} />}</span><div><strong>{item.title}</strong><small>{item.detail}</small></div><span className="fpw-step-number">0{index+1}</span></li>;
    })}</ol>
    {error && <div className="fpw-alert" role="alert">{error}{offline && ' 已保留本地结果。可重新连接任务，或新建方案。'}{offline && <button onClick={() => { setOffline(false); setError(''); }}>重新连接</button>}</div>}
    {storageError && <div className="fpw-alert" role="status">{storageError}</div>}
    {configured === false && <div className="fpw-notice"><ScanLine size={18} /><span>AI 服务尚未接入。配置服务端模型密钥后即可开始识别，页面不会生成模拟方案。</span></div>}
    {restoring ? <div className="fpw-loading"><LoaderCircle className="fpw-spin" />正在恢复方案…</div> : <div className="fpw-layout">
      <aside className="fpw-source">
        <div className="fpw-section-heading"><span className="fpw-kicker">原始依据</span><span>01 / 图纸</span></div>
        {image ? <button className="fpw-source-image" onClick={() => openImage(image, '原始户型图')} title="放大查看原始户型图"><img src={image} alt="用户上传的原始户型图" /><span>点击放大核对</span></button> : <button className={`fpw-upload ${dragging ? 'is-dragging' : ''}`} disabled={locked} onClick={() => fileRef.current?.click()} onDragOver={event => { event.preventDefault(); setDragging(true); }} onDragLeave={() => setDragging(false)} onDrop={event => { event.preventDefault(); setDragging(false); void upload(event.dataTransfer.files[0]); }}>
          <span className="fpw-upload-mark"><Upload size={28} /></span><strong>上传你的户型图</strong><span>拖入图片，或点击选择文件</span><small>PNG / JPG / WebP · 最大 12 MB</small>
        </button>}
        <input ref={fileRef} className="fpw-file-input" aria-label="上传户型图" type="file" accept="image/png,image/jpeg,image/webp" onChange={event => { void upload(event.target.files?.[0]); event.target.value = ''; }} />
        {filename && <div className="fpw-filename"><FileImage size={16}/><span title={filename}>{filename}</span>{!job && <button disabled={locked} onClick={() => fileRef.current?.click()}>更换</button>}</div>}
        <div className="fpw-source-guide"><h3>什么样的图纸更合适？</h3><p><CheckCircle2 size={15}/> 清晰、完整的单层住宅平面图</p><p><CheckCircle2 size={15}/> 墙体与门窗明确，带房间名称更好</p><p><CheckCircle2 size={15}/> 只保留一个最终方案，无拆改批注</p><small>暂不支持复式、错层或多方案叠图。无法看清的结构会列为待确认内容。</small></div>
        {job && <div className="fpw-task-meta"><span>方案编号 {job.id.slice(0, 8)}</span><span>{job.style}</span><small>服务端任务保留至 {new Date(job.expiresAt).toLocaleString('zh-CN')}；重启会失效。当前结果自动保存在本浏览器，请及时导出。</small></div>}
      </aside>
      <section className="fpw-main">
        {!job ? <>
          <div className="fpw-section-heading"><div><span className="fpw-kicker">设计偏好</span><h2>先定下家的气质</h2></div><span>02 / 风格</span></div>
          <div className="fpw-style-grid" role="group" aria-label="选择装修风格">{styles.map((item, index) => <button key={item} className={`fpw-style ${style === item ? 'is-selected' : ''}`} aria-pressed={style === item} disabled={locked} onClick={() => setStyle(item)}><span className="fpw-style-swatch" style={{ background: styleColors[index] }}><span style={{ background: styleColors[(index+2)%6] }} /></span><strong>{item}</strong>{style === item && <Check size={16}/>}</button>)}</div>
          <label className="fpw-label" htmlFor="fpw-preferences">关于这个家，还有什么想法？<span>选填</span></label>
          <textarea id="fpw-preferences" maxLength={1200} value={preferences} disabled={locked} onChange={e => setPreferences(e.target.value)} placeholder="例如：喜欢暖色灯光，客厅尽量通透，保留原有墙体和门窗。" rows={4}/>
          <div className="fpw-delivery"><FileText size={24}/><div><h3>你将得到一份可下载的装修汇报</h3><p>户型分析 · 全屋设计规范 · 分空间效果图 · 材质搭配 · 待确认事项</p><span>可导出可编辑 PPT，以及适合分享的 PDF</span></div></div>
          <div className="fpw-start"><p>识别消耗 1 积分，每次空间生图消耗 1 积分。明确错误最多自动重生成一次，并另计 1 积分；规划、复核和汇报不额外扣分。</p><button className="fpw-button fpw-primary" disabled={!image || configured !== true || locked} onClick={() => void submit('jobs', { image, style, preferences })}>{pending ? <LoaderCircle className="fpw-spin" size={18}/> : <ScanLine size={18}/>}开始识别户型<ArrowRight size={17}/></button></div>
        </> : <>
          <div className="fpw-live" role="status" aria-live="polite"><span className={`fpw-live-icon ${job.stage === 'complete' ? 'is-complete' : ''}`}>{active && !offline ? <LoaderCircle className="fpw-spin" size={22}/> : job.stage === 'complete' ? <Check size={22}/> : <ScanLine size={22}/>}</span><div><strong>{job.stage === 'complete' ? (job.omittedNames.length ? '部分空间汇报已就绪' : '全屋装修汇报已就绪') : steps[step].title}</strong><p>{job.message}</p></div></div>
          {job.stage === 'failed' && <div className="fpw-alert" role="alert"><div>{job.error}</div><button disabled={locked || offline} onClick={() => void submit(`jobs/${job.id}/action`, { action: 'retry' })}>重试当前节点{job.failedStage === 'analysis' ? '（识别成功扣 1 积分）' : ''}</button></div>}
          {job.analysis && <section className="fpw-block"><div className="fpw-section-heading"><h2>识别到的空间</h2><span>{job.analysis.rooms.length} 个空间</span></div><p className="fpw-summary">{job.analysis.summary}</p>
            {!job.analysis.supported && <div className="fpw-alert">{job.analysis.reason}</div>}
            <div className="fpw-rooms">{job.analysis.rooms.map(room => <article key={room.id} className="fpw-room"><div><span className="fpw-room-dot"/>{job.stage === 'awaiting_analysis' ? <input aria-label={`空间名称 ${room.id}`} value={labels[room.id] ?? room.name} maxLength={60} disabled={locked || offline} onChange={e => setLabels({ ...labels, [room.id]: e.target.value })}/> : <strong>{room.name}</strong>}</div><p>{room.position}</p><details><summary>查看墙体、门窗与待确认内容</summary>{[['墙体', room.walls], ['门', room.doors], ['窗', room.windows], ['待确认', room.uncertain]].map(([label, values]) => <p key={label as string}><b>{label}：</b>{(values as string[]).join('；') || '无明确记录'}</p>)}</details></article>)}</div>
            {job.analysis.connections.length > 0 && <div className="fpw-connections">{job.analysis.connections.map((c, index) => <span key={index}>{job.analysis!.rooms.find(r => r.id === c.from)?.name} ↔ {job.analysis!.rooms.find(r => r.id === c.to)?.name}<small>{c.kind === 'open' ? '开放连通' : c.kind === 'door' ? '通过门连接' : '连接待确认'}</small></span>)}</div>}
            {job.analysis.uncertainties.length > 0 && <div className="fpw-uncertainties"><strong>待确认内容</strong><ul>{job.analysis.uncertainties.map((item, i) => <li key={i}>{item}</li>)}</ul></div>}
            {job.stage === 'awaiting_analysis' && job.analysis.supported && <div className="fpw-confirm-analysis"><label className="fpw-label" htmlFor="fpw-notes">核对说明<span>选填</span></label><textarea id="fpw-notes" value={notes} onChange={e => setNotes(e.target.value)} maxLength={1200} rows={2} placeholder="补充房间用途、希望保留的布置等。若墙体或连通关系识别错误，请换图重新识别。" disabled={locked || offline}/><label className="fpw-check"><input type="checkbox" checked={confirmedAnalysis} onChange={e => setConfirmedAnalysis(e.target.checked)}/>我已对照原图核对空间关系，并了解标记的不确定内容</label><p className="fpw-cost">接下来最多生成 {job.analysis.rooms.length} 个空间，每个空间含一次纠错最多消耗 2 积分。开放式客餐厅可能合并为一张图。</p><button className="fpw-button fpw-primary" disabled={locked || offline || !confirmedAnalysis || Object.values(labels).some(v => !v.trim())} onClick={() => void submit(`jobs/${job.id}/action`, { action: 'continue', confirmed: true, labels, notes })}>确认并生成装修方案<ArrowRight size={17}/></button></div>}
          </section>}
          {job.design && <section className="fpw-block"><div className="fpw-section-heading"><div><span className="fpw-kicker">全屋共用</span><h2>{job.design.theme}</h2></div><span>{job.style}</span></div><p className="fpw-summary">{job.design.concept}</p><div className="fpw-palette">{job.design.palette.map((color, i) => <div key={i}><span style={{ background: color.color }}/><strong>{color.name}</strong><small>{color.color}</small></div>)}</div><dl className="fpw-spec">{[['地板', job.design.floor], ['墙面', job.design.wall], ['灯光', job.design.lighting], ['家具', job.design.furniture]].map(([label, content]) => <div key={label}><dt>{label}</dt><dd>{content}</dd></div>)}</dl></section>}
          {job.results.length > 0 && <section className="fpw-block"><div className="fpw-section-heading"><h2>空间效果图与检查结果</h2><span>{job.results.filter(r => r.image).length} / {job.design?.spaces.length} 张</span></div><div className="fpw-results">{job.results.map(result => {
            const space = job.design!.spaces.find(s => s.id === result.spaceId)!;
            return <article key={result.spaceId} className="fpw-result">
              {result.image ? <button className="fpw-result-image" onClick={() => openImage(result.image!, space.name)}><img src={result.image} alt={`${space.name}装修效果图`}/><span>放大查看</span></button> : <div className="fpw-image-placeholder">{result.status === 'error' ? <FileImage size={28}/> : <LoaderCircle className="fpw-spin" size={28}/>}<span>{statusName(result)}</span></div>}
              <div className="fpw-result-info"><div><h3>{space.name}</h3><span className={`fpw-status is-${result.status}`}>{statusName(result)}</span></div><p>{space.idea}</p><small>视角：{space.camera.position} → {space.camera.lookAt}</small>
              {result.review && <details open={result.status === 'fail' || result.status === 'uncertain'}><summary>查看四项检查 · {result.attempts > 1 ? '已尝试纠错一次' : '首次生成'}</summary>{(['structure', 'openings', 'relations', 'style'] as const).map((key, i) => <p key={key}><b>{['空间结构', '门窗位置', '空间关系', '风格一致性'][i]} · {({ pass: '通过', fail: '存在问题', uncertain: '待确认' })[result.review![key].status]}：</b>{result.review![key].reason}</p>)}</details>}
              {result.error && <p className="fpw-result-error">{result.error}</p>}
              {job.stage === 'awaiting_review' && result.image && ['pass', 'uncertain'].includes(result.status) && <label className="fpw-check"><input type="checkbox" checked={accepted.includes(result.spaceId)} onChange={e => setAccepted(e.target.checked ? [...accepted, result.spaceId] : accepted.filter(id => id !== result.spaceId))}/>{result.status === 'uncertain' ? '我已对照原图确认，采用这张效果图' : '将此空间纳入汇报'}</label>}
              {['fail', 'error'].includes(result.status) && <p className="fpw-excluded">此空间不会进入正式汇报。</p>}
              </div>
            </article>;
          })}</div>{job.stage === 'awaiting_review' && <div className="fpw-review-action"><p>已选择 {accepted.length} / {job.design?.spaces.length} 个空间。未选空间会在汇报中明确标记为未交付。</p><button className="fpw-button fpw-primary" disabled={!accepted.length || locked || offline} onClick={() => void submit(`jobs/${job.id}/action`, { action: 'confirm', acceptedIds: accepted })}>确认并生成汇报<ArrowRight size={17}/></button></div>}</section>}
          {job.stage === 'complete' && job.report && <section className="fpw-report"><span className="fpw-kicker">你的装修汇报</span><h2>{job.report.title}</h2><p>{job.report.introduction}</p>{job.omittedNames.length > 0 && <div className="fpw-alert">本次为部分空间方案，未交付：{job.omittedNames.join('、')}。</div>}<div className="fpw-export-actions"><button className="fpw-button fpw-primary" disabled={Boolean(pending)} onClick={() => void download('pptx')}>{pending === 'pptx' ? <LoaderCircle className="fpw-spin" size={17}/> : <Download size={17}/>}下载 PPT</button><button className="fpw-button fpw-secondary" disabled={Boolean(pending)} onClick={() => void download('pdf')}>{pending === 'pdf' ? <LoaderCircle className="fpw-spin" size={17}/> : <Download size={17}/>}下载 PDF</button></div><small>PPT 中的文字可编辑；PDF 按页面图像导出。方案用于设计沟通，施工前需现场复核。</small></section>}
        </>}
      </section>
    </div>}
    {preview && <dialog ref={dialogRef} className="fpw-dialog" onClose={() => setPreview(null)} onClick={e => { if (e.target === e.currentTarget) dialogRef.current?.close(); }}><header><h2>{preview.title}</h2><button autoFocus aria-label="关闭图片预览" onClick={() => dialogRef.current?.close()}><X size={22}/></button></header><img src={preview.image} alt={preview.title}/></dialog>}
  </div>;
}



