import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { DesignStyle } from '../stores/appStore';
import type { GenerationJob } from '../services/aiClient';
import './ResidentialBoard.css';

type Style = { key: DesignStyle; name: string; image: string; materials: string[]; note: string };
type Plate = { name: string; imageUrl: string };
interface BoardProps {
  stage: 1 | 2 | 3;
  recognizing: boolean;
  busy: boolean;
  submitting: boolean;
  recoverable: boolean;
  reconnect: (() => void) | null;
  projectName: string;
  floorPlan: string;
  fileLabel?: string;
  style: Style;
  options: Style[];
  matched: boolean;
  reference?: string;
  rooms: string[];
  results: Plate[];
  progress: GenerationJob | null;
  issue: string;
  recovery: boolean;
  retryRooms?: () => void;
  resume?: () => void;
  archive: ReactNode;
  extras: ReactNode;
  onFile: (file?: File) => void;
  onStyle: (style: DesignStyle) => void;
  onGenerate: () => void;
  onReport: () => void;
  onReset: () => void;
  onEdit?: (index: number) => void;
  compare: (cover: string) => ReactNode;
}
const coverName = '全屋总览';
function SheetHeading({ title, code }: { title: string; code: string }) {
  return (
    <div className="desk-heading">
      <strong>{title}</strong>
      <small>{code}</small>
    </div>
  );
}
export default function ResidentialBoard(p: BoardProps) {
  const input = useRef<HTMLInputElement>(null),
    picker = useRef<HTMLDialogElement>(null);
  const [selection, select] = useState<string | null>(null),
    [comparing, compare] = useState(false);
  const setup = p.stage === 1,
    final = p.stage === 3;
  const images = new Map<string, string>();
  if (!setup && (!final || p.busy)) {
    if (p.progress?.cover) images.set(coverName, p.progress.cover);
    for (const r of p.progress?.rooms || []) if (r.imageUrl) images.set(r.name, r.imageUrl);
  }
  if (!setup) for (const r of p.results) if (r.imageUrl) images.set(r.name, r.imageUrl);
  const names = [...new Set([coverName, ...p.rooms, ...images.keys(), ...(p.progress?.failedRooms || [])])];
  const failed = names.filter((n) => !images.has(n) && (p.progress?.failedRooms?.includes(n) || (final && !p.busy)));
  const total = Math.max(names.length - 1, p.progress?.totalRooms || 0);
  const done = images.size - Number(images.has(coverName));
  const arrived = [...images.keys()];
  const [unseen, setUnseen] = useState<string[]>([]);
  const [known, setKnown] = useState<string[]>(() => arrived);
  const additions = arrived.filter((n) => !known.includes(n));
  if (additions.length) {
    setKnown([...known, ...additions]);
    const first = selection ?? arrived[0];
    if (!selection) select(first);
    setUnseen([...unseen, ...additions.filter((n) => n !== first)]);
  }
  function viewPlate(n: string) {
    select(n);
    compare(false);
    setUnseen((prev) => prev.filter((item) => item !== n));
  }
  const latest = unseen.at(-1);
  const [quiet, setQuiet] = useState(false);
  const phase = p.progress?.stage;
  const currentRoom =
    !p.reconnect && p.busy
      ? names.find(
          (n) =>
            !images.has(n) &&
            (p.progress?.message.startsWith(`正在生成${n}效果图`) ||
              p.progress?.message.startsWith(`正在复核${n}效果图`)),
        )
      : undefined;
  const watching = p.busy && !p.recognizing && !p.submitting && !p.reconnect;
  useEffect(() => {
    setQuiet(false);
    if (!watching) return;
    const timer = window.setTimeout(() => setQuiet(true), 30_000);
    return () => window.clearTimeout(timer);
  }, [watching, done, phase, images.size]);
  function feedback() {
    if (p.reconnect) return `暂时无法更新进度，已返回 ${images.size} 张图。`;
    if (p.submitting) return '正在提交图纸…';
    if (p.recovery) return '任务需要处理，请查看任务记录。';
    if (p.recognizing) return '正在识别户型，读取房间与门窗。';
    if (final && !p.busy)
      return failed.length
        ? `${done} 个空间已完成，${failed.join('、')}未生成。`
        : '全屋方案已就绪，可以打开完整汇报。';
    if (final && p.busy) return '正在重试未完成的空间，已有图纸可以继续查看。';
    if (phase === 'queued') return '任务已进入生成队列。';
    if (phase === 'plan-analysis') return '正在核对户型结构。';
    if (phase === 'room-review' && currentRoom) return `正在复核${currentRoom}效果图 · 已完成 ${done}/${total} 个空间`;
    if (phase === 'cover-generation') return `已识别 ${total} 个空间，正在生成全屋总览。`;
    if (images.size) return `${latest || arrived.at(-1)}已出图 · 已完成 ${done}/${total} 个空间`;
    return total ? `已识别 ${total} 个空间，正在准备出图。` : '正在读取生成任务。';
  }
  const name = selection && images.has(selection) ? selection : images.keys().next().value;
  const image = name && images.get(name),
    output = Boolean(image);
  const stylePhoto = p.reference || p.style.image;
  const roomIndex = p.results.findIndex((r) => r.name === name) - 1;
  const reference = (
    <div className="desk-reference">
      {stylePhoto && <img src={stylePhoto} alt={`${p.style.name}参考图`} />}
      <div>
        <small>{p.matched ? '同款参考' : '风格参考'}</small>
        <b>{p.style.name}</b>
      </div>
    </div>
  );
  const openFile = () => input.current?.click();
  const countKnown = p.rooms.length > 0 || Boolean(p.progress?.totalRooms) || final;
  return (
    <section className="residential-desk" aria-label="住宅设计工作台">
      <header className="desk-mast">
        <div>
          <small>RESIDENTIAL DESIGN STUDIO</small>
          <h1>住宅设计工作台</h1>
        </div>
        <div className="desk-project">
          <small>当前项目</small>
          <b>{p.projectName}</b>
        </div>
      </header>
      <div className="desk-layout">
        <section className="desk-left">
          <SheetHeading
            title={output ? '方案图板' : '户型图纸'}
            code={output ? 'OUTPUT / ' + String(names.indexOf(name!)).padStart(2, '0') : 'INPUT / 01'}
          />
          <div
            className={'desk-canvas' + (!output ? ' desk-grid' : '') + (p.recognizing ? ' desk-reading' : '')}
            onDragOver={setup ? (e) => e.preventDefault() : undefined}
            onDrop={
              setup
                ? (e) => {
                    e.preventDefault();
                    p.onFile(e.dataTransfer.files[0]);
                  }
                : undefined
            }
          >
            {!output && !p.floorPlan ? (
              setup ? (
                <div className="desk-empty">
                  <img src="/residential-drawing.svg" alt="" />
                  <div>
                    <small>DRAWING INPUT</small>
                    <h2>放入你的户型图</h2>
                    <p>
                      拖入平面图，或从设备中选择。
                      <br />
                      支持 JPG、PNG、WEBP。
                    </p>
                    <button className="desk-primary" onClick={openFile}>
                      ↑　选择户型图
                    </button>
                  </div>
                </div>
              ) : (
                <p className="desk-placeholder">暂无原始户型图</p>
              )
            ) : (
              <>
                {output && comparing && name === coverName && p.floorPlan ? (
                  p.compare(image!)
                ) : (
                  <img
                    className={'desk-sheet ' + (!output ? 'original' : name === coverName ? 'cover' : 'room')}
                    key={name || 'plan'}
                    onLoad={(e) => {
                      if (output) e.currentTarget.classList.add('desk-image-ready');
                    }}
                    src={image || p.floorPlan}
                    alt={name || '原始户型平面图'}
                  />
                )}
                <span className="desk-tag">{name || '原始户型'}</span>
                {setup ? (
                  <button className="desk-image-action" onClick={openFile}>
                    更换图纸
                  </button>
                ) : output && name === coverName && p.floorPlan ? (
                  <button className="desk-image-action" aria-pressed={comparing} onClick={() => compare(!comparing)}>
                    {comparing ? '结束对照' : '对照原图'}
                  </button>
                ) : (
                  roomIndex >= 0 &&
                  p.onEdit && (
                    <button className="desk-image-action" onClick={() => p.onEdit?.(roomIndex)}>
                      局部编辑
                    </button>
                  )
                )}
              </>
            )}
            {setup && (
              <input
                ref={input}
                type="file"
                hidden
                aria-label="选择户型图"
                accept="image/png,image/jpeg,image/webp"
                onChange={(e) => {
                  p.onFile(e.target.files?.[0]);
                  e.target.value = '';
                }}
              />
            )}
          </div>
          <div className="desk-caption">
            <span>{output ? `${name} · ${p.style.name}` : p.fileLabel || '原始图纸'}</span>
            <small>
              {output ? 'PLATE' : 'PLAN'} — {output ? String(names.indexOf(name!)).padStart(2, '0') : '01'}
            </small>
          </div>
          {!setup && (
            <div className="desk-feedback">
              <div>
                <strong role="status" aria-atomic="true">
                  {feedback()}
                </strong>
                {quiet && p.recoverable && <p>可稍后从「我的项目」继续查看。</p>}
              </div>
              {p.reconnect ? (
                <button className="desk-link" onClick={p.reconnect}>
                  重新连接
                </button>
              ) : (
                latest && (
                  <button className="desk-link" onClick={() => viewPlate(latest)}>
                    查看{latest}
                  </button>
                )
              )}
            </div>
          )}
          {setup ? (
            <div className="desk-note">
              <b>{p.floorPlan ? '图纸已就绪' : '什么样的图纸适合上传？'}</b>
              <p>
                {p.floorPlan
                  ? '确认右侧风格后，即可开始全屋设计。'
                  : '墙线、门窗和房间分隔清晰即可；CAD 或 PDF 请先导出为图片。'}
              </p>
            </div>
          ) : (
            (images.size > 0 || p.rooms.length > 0) && (
              <section className="desk-index">
                <div className="desk-heading">
                  <b>空间索引</b>
                  <small>SPACE INDEX</small>
                </div>
                <div className="desk-strip">
                  {names.map((n, i) => (
                    <button
                      key={n}
                      disabled={!images.has(n)}
                      aria-pressed={name === n}
                      aria-label={`${n} · ${images.has(n) ? '已出图' : failed.includes(n) ? '未生成' : '待返回'}`}
                      onClick={() => {
                        viewPlate(n);
                      }}
                    >
                      <span className={unseen.includes(n) ? 'desk-new-plate' : undefined}>
                        {unseen.includes(n) && <i>新</i>}
                        {images.has(n) ? <img src={images.get(n)} alt="" /> : failed.includes(n) ? '未生成' : '待返回'}
                      </span>
                      <label>
                        {n}
                        <small>{String(i).padStart(2, '0')}</small>
                      </label>
                    </button>
                  ))}
                </div>
              </section>
            )
          )}
        </section>
        <aside className="desk-aside">
          <SheetHeading
            title={setup ? '设计设定' : final ? '方案档案' : '任务记录'}
            code={(setup ? 'BRIEF' : final ? 'DOSSIER' : 'LOG') + ' / 01'}
          />
          {setup ? (
            <>
              {stylePhoto && <img className="desk-style-hero" src={stylePhoto} alt="当前风格参考" />}
              <div className="desk-row">
                <h2>{p.style.name}</h2>
                <button className="desk-link" onClick={() => picker.current?.showModal()}>
                  更换风格
                </button>
              </div>
              <p>{p.style.materials.join(' · ') || p.style.note}</p>
              <hr />
              <b>本次生成</b>
              <dl>
                <dt>户型识别</dt>
                <dd>1 积分</dd>
                <dt>封面与空间效果图</dt>
                <dd>1 积分 / 张</dd>
              </dl>
              <button className="desk-primary wide" disabled={!p.floorPlan || p.busy} onClick={p.onGenerate}>
                开始生成 <span>→</span>
              </button>
              <p>{p.floorPlan ? '按实际出图数量结算。' : '请先上传户型图。'}</p>
              <dialog ref={picker} className="desk-picker" aria-label="选择空间风格">
                <div className="desk-row">
                  <h2>选择空间风格</h2>
                  <button onClick={() => picker.current?.close()}>关闭</button>
                </div>
                <div>
                  {p.options
                    .filter((s) => s.image)
                    .map((s) => (
                      <button
                        key={s.key}
                        aria-pressed={s.key === p.style.key}
                        onClick={() => {
                          p.onStyle(s.key);
                          picker.current?.close();
                        }}
                      >
                        <img src={s.image} alt="" loading="lazy" />
                        {s.name}
                      </button>
                    ))}
                </div>
              </dialog>
            </>
          ) : (
            <>
              <small>{final ? 'DESIGN SET / 01' : p.matched ? 'MATCHED REFERENCE' : 'RENDER IN PROGRESS'}</small>
              <h2>
                {final
                  ? failed.length
                    ? `${failed.length} 个空间需要重试`
                    : `${p.style.name} · 全屋方案`
                  : p.recovery
                    ? '任务待处理'
                    : p.submitting
                      ? '正在提交…'
                      : p.recognizing
                        ? '正在识别户型'
                        : '空间逐一成图'}
              </h2>
              {p.submitting ? (
                <p>正在建立项目任务。</p>
              ) : p.recognizing ? (
                <p>
                  {p.matched
                    ? '已带入同款风格及参考，识别后会自动生成。'
                    : '正在读取图纸中的墙体与空间，识别后会自动生成。'}
                </p>
              ) : final ? (
                <p>
                  {failed.length
                    ? '已完成的图纸保留在左侧，可以先查看。'
                    : `全屋总览与 ${Math.max(0, images.size - 1)} 个空间效果均已就绪。`}
                </p>
              ) : (
                <>
                  <div className="desk-count">
                    {done}
                    {countKnown && <em> / {total}</em>}
                  </div>
                  <p>{`个空间已出图 · 总览${images.has(coverName) ? '已就绪' : '待返回'}`}</p>
                </>
              )}
              {!final && !p.recognizing && !p.submitting && countKnown && (
                <ul>
                  {names.map((n) => (
                    <li key={n} className={n === currentRoom ? 'desk-active-room' : undefined}>
                      {n}
                      <span>
                        {images.has(n)
                          ? '✓ 已出图'
                          : failed.includes(n)
                            ? '未生成'
                            : n === currentRoom
                              ? phase === 'room-review'
                                ? '复核中'
                                : '生成中'
                              : '待返回'}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
              <hr />
              {reference}
              {final && (
                <dl>
                  <dt>成果图纸</dt>
                  <dd>{images.size} 张</dd>
                  <dt>空间范围</dt>
                  <dd>{names.slice(1).join(' · ') || '全屋'}</dd>
                </dl>
              )}
              {final && (
                <button className="desk-primary wide desk-report" onClick={p.onReport}>
                  查看完整汇报 <span>→</span>
                </button>
              )}
              {p.archive}
            </>
          )}
          {p.issue && (
            <div role="alert" className="desk-issue">
              {p.issue}
              {/积分不足|INSUFFICIENT/.test(p.issue) && <a href="/subscription"> 去补充积分 →</a>}
            </div>
          )}
          {p.resume && (
            <button className="desk-primary wide" onClick={p.resume}>
              继续识别并生成
            </button>
          )}
          {p.retryRooms && (
            <button className="desk-link" onClick={p.retryRooms} disabled={p.busy}>
              {p.busy ? '正在重试…' : failed.length === 1 ? `仅重试${failed[0]}` : '重试未完成空间'}
            </button>
          )}
          {(final || p.recovery) && !p.busy && (
            <div>
              <button className="desk-link" onClick={p.onReset}>
                开始新方案
              </button>
            </div>
          )}
        </aside>
      </div>
      {p.extras}
      <footer>JYZ　/　RESIDENTIAL WORKS</footer>
    </section>
  );
}
