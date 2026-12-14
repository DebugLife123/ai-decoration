import RoomImageEditor from '../components/RoomImageEditor';
import { generateLocalEdit } from './designerLocalEdit';
import { useEffect, useRef, useState } from 'react';
import type { DesignerProject } from '../types/designerPlan';
import { readAuthSession, sessionAuthorizationHeaders } from '../services/authSession';
import { readImage } from '../services/inspirationPlan';

const endpoint = '/api/designer-plans';
const sessionKey = () => `designer-plan:${readAuthSession()?.user.id || ''}`;
async function request(path: string, data?: unknown) {
  const r = await fetch(endpoint + path, {
    method: data === undefined ? 'GET' : 'POST',
    headers: { ...sessionAuthorizationHeaders(), 'Content-Type': 'application/json' },
    body: data === undefined ? undefined : JSON.stringify(data),
  });
  const v = await r.json();
  if (!r.ok) throw new Error(v.error || '请求失败');
  return v;
}
export async function createDesignerProject(file: File, style: string, styleNote: string) {
  const { data } = await readImage(file);
  const { id } = await request('', { source: data, style, styleNote });
  sessionStorage.setItem(sessionKey(), id);
  return id as string;
}
export const rememberedDesignerProject = () => {
  const linked = new URLSearchParams(location.search).get('project');
  return linked && /^[a-f0-9-]{36}$/.test(linked) ? linked : sessionStorage.getItem(sessionKey());
};
export const forgetDesignerProject = () => {
  sessionStorage.removeItem(sessionKey());
  const url = new URL(location.href);
  url.searchParams.delete('project');
  history.replaceState(history.state, '', url);
};
function Asset({ path, alt, download }: { path: string; alt: string; download?: string }) {
  const [src, setSrc] = useState(''),
    [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    let url = '';
    async function load() {
      try {
        const response = await fetch(endpoint + path, {
          headers: sessionAuthorizationHeaders(),
          signal: controller.signal,
        });
        if (!response.ok) throw new Error();
        const blob = await response.blob();
        if (!controller.signal.aborted) {
          url = URL.createObjectURL(blob);
          setSrc(url);
        }
      } catch {
        if (!controller.signal.aborted) setFailed(true);
      }
    }
    void load();
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [path]);
  if (!src)
    return (
      <small>
        {alt} · {failed ? '读取失败，请刷新页面' : '读取中'}
      </small>
    );
  return (
    <>
      <img className="dp-result" src={src} alt={alt} />
      {download && (
        <a className="dp-download" href={src} download={download}>
          下载当前图
        </a>
      )}
    </>
  );
}

type Act = (action: string, body: object) => Promise<void>;
function ResultViewer({
  project,
  sending,
  act,
  reload,
}: {
  project: DesignerProject;
  sending: boolean;
  act: Act;
  reload: () => void;
}) {
  const [selected, select] = useState('');
  const [editing, setEditing] = useState(false);
  const [editor, setEditor] = useState<{ base: string; url: string; subject: string } | null>(null);
  const [editError, setEditError] = useState(''),
    [loadingEdit, setLoadingEdit] = useState(false);
  useEffect(
    () => () => {
      if (editor) URL.revokeObjectURL(editor.url);
    },
    [editor],
  );
  const versions = project.candidates;
  const latest = versions.length - 1;
  if (latest < 0) return null;
  const index = versions.findIndex((v) => v.subject === selected);
  const shown = index < 0 ? latest : index,
    current = versions[shown];
  async function openEditor() {
    setEditError('');
    setLoadingEdit(true);
    try {
      const r = await fetch(`${endpoint}/${project.id}/image/${current.image}`, {
        headers: sessionAuthorizationHeaders(),
      });
      if (!r.ok) throw Error('无法读取当前图片，请刷新后再试。');
      setEditor({
        base: current.image,
        subject: current.subject,
        url: URL.createObjectURL(await r.blob()),
      });
    } catch (e) {
      setEditError((e as Error).message);
    } finally {
      setLoadingEdit(false);
    }
  }
  const currentRoom = project.sheet?.rooms.find((r) => r.label === current.subject);
  const shot = currentRoom && project.shots?.[currentRoom.id];
  const change = (i: number) => select(i === latest ? '' : versions[i].subject);
  return (
    <article className="dp-viewer">
      <label>
        查看结果{' '}
        <select
          aria-label="选择查看空间"
          value={shown}
          onChange={(e) => change(Number(e.target.value))}
        >
          {versions.map((v, i) => (
            <option key={v.image} value={i}>
              {v.subject}
            </option>
          ))}
        </select>
      </label>
      <div className="dp-frame">
        <Asset
          key={current.image}
          path={`/${project.id}/image/${current.image}`}
          alt={current.subject}
          download={current.subject}
        />
      </div>
      <div className="dp-view-controls">
        <button disabled={shown === 0} onClick={() => change(shown - 1)}>
          上一张
        </button>
        <span>
          {shown + 1} / {versions.length}
        </span>
        <button disabled={shown === latest} onClick={() => change(shown + 1)}>
          下一张
        </button>
      </div>
      {shot && (
        <details key={'shot:' + current.image}>
          <summary>查看本图机位与取景依据</summary>
          <p>
            站位：{shot.station}
            <br />
            朝向：{shot.toward}
            <br />
            画面范围：{shot.visible}
          </p>
        </details>
      )}
      {['decision', 'done', 'blocked'].includes(project.phase) && !project.retryPhase && (
        <div className="dp-actions">
          <button disabled={sending || loadingEdit} onClick={() => void openEditor()}>
            {loadingEdit ? '读取图片…' : '局部修改'}
          </button>
          <small>生成修改预览 0.5 积分，采用后替换。</small>
        </div>
      )}
      {editError && <p role="alert">{editError}</p>}
      {editor && (
        <RoomImageEditor
          fineSelection
          key={'editor:'+editor.base}
          roomName={editor.subject}
          imageUrl={editor.url}
          currentVersionId={editor.base}
          versions={[]}
          onRestore={async () => {}}
          onClose={() => setEditor(null)}
          onGenerate={(mask, instruction) =>
            generateLocalEdit(editor.url, mask, instruction, editor.subject, project.style)
          }
          onAdopt={async (v) => {
            await request(`/${project.id}/adopt-edit`, {
              revision: project.revision,
              image: editor.base,
              replacement: v.imageUrl,
              instruction: v.instruction,
            });
            select(editor.subject);
            setEditor(null);
            reload();
          }}
        />
      )}
      {current.subject !== '全屋鸟瞰' && (
        <details key={'review:'+current.image}>
          <summary>{current.adopted ? '修改说明' : '查看最终图复核依据'}</summary>
          <p>{current.note}</p>
        </details>
      )}
      {current.subject === '全屋鸟瞰' && project.approved && project.phase !== 'decision' && (
        <small>修改此图不会重新生成已完成的空间图。</small>
      )}
      {project.phase === 'decision' && shown === latest && (
        <>
          <div className="dp-actions">
            <button
              className="dp-primary"
              disabled={sending}
              onClick={() => void act('approve', { image: current.image })}
            >
              使用这版鸟瞰，进入逐房出图
            </button>
            <button disabled={sending} aria-expanded={editing} onClick={() => setEditing(!editing)}>
              {editing ? '收起人工修改' : '人工修改'}
            </button>
          </div>
          {editing && <ManualReview base={current.image} sending={sending} act={act} />}
        </>
      )}
      {project.phase === 'decision' && shown !== latest && (
        <button onClick={() => change(latest)}>返回待确认的鸟瞰版本</button>
      )}
    </article>
  );
}

function ManualReview({ base, act, sending }: { base: string; act: Act; sending: boolean }) {
  const [file, setFile] = useState<File | null>(null),
    [note, setNote] = useState(''),
    [error, setError] = useState(''),
    [reading, setReading] = useState(false);
  async function submit() {
    if (!file || reading || sending) return;
    setError('');
    setReading(true);
    try {
      const { data } = await readImage(file);
      await act('manual', { image: base, replacement: data, note: note.trim() });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setReading(false);
    }
  }
  return (
    <section className="dp-manual">
      <h3>人工核图与修改</h3>
      <p>下载当前鸟瞰，对照原图修改后上传。确认后，各空间将以修改稿为参考出图。</p>
      <label>
        上传修改稿（PNG / JPG）
        <input
          type="file"
          accept="image/png,image/jpeg"
          onChange={(e) => {
            setFile(e.target.files?.[0] || null);
            setError('');
          }}
        />
      </label>
      <label>
        修改说明（选填）
        <textarea value={note} maxLength={1000} onChange={(e) => setNote(e.target.value)} />
      </label>
      {error && <p role="alert">{error}</p>}
      <button
        className="dp-primary"
        disabled={!file || reading || sending}
        onClick={() => void submit()}
      >
        确认修改稿并生成各空间
      </button>
    </section>
  );
}
export default function DesignerRun({ id, reset }: { id: string; reset: () => void }) {
  const [p, set] = useState<DesignerProject | null>(null),
    [answers, answer] = useState<Record<string, string>>({}),
    [roomNames, setRoomNames] = useState<Record<string, string>>({}),
    [error, setError] = useState(''),
    [sending, send] = useState(false),
    [tick, refresh] = useState(0);
  const gate = useRef(false);
  useEffect(() => {
    let live = true,
      t: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const v: DesignerProject = await request('/' + id);
        if (!live) return;
        set(v);
        if (v.phase === 'confirm') {
          answer((old) => ({ ...v.answers, ...old }));
        }
        if (['reading', 'bird', 'rooms'].includes(v.phase)) t = setTimeout(() => void poll(), 1500);
      } catch (e) {
        if (live) setError((e as Error).message);
      }
    }
    void poll();
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [id, tick]);
  async function act(action: string, body: object) {
    if (gate.current || !p) return;
    gate.current = true;
    send(true);
    setError('');
    try {
      await request(`/${id}/${action}`, { revision: p.revision, ...body });
      refresh((x) => x + 1);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      gate.current = false;
      send(false);
    }
  }
  const qs = p?.sheet?.questions || [],
    rooms = p?.sheet?.rooms || [],
    busy = !p || ['reading', 'bird', 'rooms'].includes(p.phase);
  return (
    <div className="dp-panel dp-live">
      <small className="dp-label">LIVE PROJECT　/　{p?.style || '识读中'}</small>
      <h2 aria-live="polite">{p?.message || '正在读取任务…'}</h2>
      {p?.phase === 'blocked' && p.retryPhase && (
        <button className="dp-primary" disabled={sending} onClick={() => void act('retry', {})}>
          重试当前步骤
        </button>
      )}
      {error && (
        <p role="alert">
          {error}{' '}
          <button
            onClick={() => {
              setError('');
              refresh((x) => x + 1);
            }}
          >
            刷新状态
          </button>
        </p>
      )}
      {p && (
        <div className="dp-live-grid">
          <section>
            <h3>原图与定位</h3>
            <div className="dp-map">
              <Asset path={`/${id}/image/source`} alt="当前版本平面方案图" />
              {qs.map((q) => (
                <a
                  key={q.id}
                  href={'#dp-' + q.id}
                  title={q.label}
                  style={{ left: `${q.x * 100}%`, top: `${q.y * 100}%` }}
                >
                  {q.id}
                </a>
              ))}
            </div>
            {rooms.length > 0 && (
              <details>
                <summary>识别空间及依据（{rooms.length}）</summary>
                {rooms.map((r) => (
                  <p key={r.id}>
                    {p.phase === 'confirm' ? (
                      <input
                        aria-label={'修订空间 ' + r.id}
                        maxLength={80}
                        value={roomNames[r.id] ?? r.label}
                        onChange={(e) => setRoomNames({ ...roomNames, [r.id]: e.target.value })}
                      />
                    ) : (
                      <b>{r.label}</b>
                    )}
                    　{r.fact}
                  </p>
                ))}
              </details>
            )}
          </section>
          <section>
            {p.phase === 'confirm' && (
              <>
                <h3>锁定本版布局</h3>
                {p.confirmedNotes?.map((note) => (
                  <p key={note}>{note}</p>
                ))}
                {qs.map((q) => (
                  <fieldset id={'dp-' + q.id} className="dp-question" key={q.id}>
                    <legend>
                      {q.id} · {q.label}
                    </legend>
                    <p>{q.fact}</p>
                    {q.choices.map((c, i) => (
                      <button
                        type="button"
                        key={i}
                        onClick={() => answer({ ...answers, [q.id]: c })}
                      >
                        {c}
                      </button>
                    ))}
                    <input
                      aria-label={q.label}
                      maxLength={240}
                      value={answers[q.id] || ''}
                      placeholder="选择或填写实际做法；不确定可留空"
                      onChange={(e) => answer({ ...answers, [q.id]: e.target.value })}
                    />
                  </fieldset>
                ))}
                <button
                  className="dp-primary"
                  disabled={sending || qs.some((q) => !answers[q.id]?.trim())}
                  onClick={() => void act('confirm', { answers, roomNames })}
                >
                  确认布局并生成鸟瞰
                </button>
              </>
            )}
            {rooms
              .filter((r) => p.roomIssues?.[r.id])
              .map((r) => (
                <p key={r.id}>
                  {r.label}：{p.roomIssues?.[r.id]}
                </p>
              ))}
            <ResultViewer
              project={p}
              sending={sending}
              act={act}
              reload={() => refresh((x) => x + 1)}
            />
            {busy && <p role="status">模型任务在服务端运行，可刷新页面查看进度。</p>}
          </section>
        </div>
      )}
      {(!busy || (!p && error)) && <button onClick={reset}>返回上传，另建方案</button>}
    </div>
  );
}
