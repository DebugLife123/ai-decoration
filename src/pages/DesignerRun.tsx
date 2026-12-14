import DesignerUploadDesk, { type DeskProps } from './DesignerUploadDesk';
import DesignerReport from './DesignerReport';
import Asset from './DesignerAsset';
import ResultViewer from './DesignerResultViewer';
import { request } from '../services/designerPlans';
import { useEffect, useRef, useState } from 'react';
import type { DesignerProject } from '../types/designerPlan';

const demoProject: DesignerProject = {
  id: 'demo',
  revision: 'demo',
  source: '',
  style: '流程示例',
  phase: 'confirm',
  answers: {},
  candidates: [],
  message: '请确认示例图上的两处疑点。',
  sheet: {
    rooms: [],
    questions: [
      {
        id: 'A',
        label: '厨房与餐厅之间是什么开口？',
        fact: '请核对厨餐开口。',
        x: 0.31,
        y: 0.53,
        choices: ['推拉门', '无门扇敞口'],
      },
      {
        id: 'B',
        label: '会客厅与品茗区是否分隔？',
        fact: '请核对两区的连通关系。',
        x: 0.75,
        y: 0.5,
        choices: ['完全敞开', '固定玻璃隔断'],
      },
    ],
  },
};
export default function DesignerRun({
  id,
  reset,
  desk,
  demo,
}: {
  id: string | null;
  reset: () => void;
  desk: DeskProps;
  demo: boolean;
}) {
  const [p, set] = useState<DesignerProject | null>(demo ? demoProject : null),
    [answers, answer] = useState<Record<string, string>>({}),
    [roomNames, setRoomNames] = useState<Record<string, string>>({}),
    [error, setError] = useState(''),
    [sending, send] = useState(false),
    [tick, refresh] = useState(0);
  const gate = useRef(false),
    touchX = useRef<number | null>(null);
  const [step, move] = useState(0),
    [back, backward] = useState(false);
  function toStep(index: number) {
    backward(index < step);
    move(index);
  }

  useEffect(() => {
    if (!id) return;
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
    if (demo) {
      set({
        ...p,
        phase: action === 'confirm' ? 'decision' : 'done',
        message:
          action === 'confirm'
            ? '示例鸟瞰待确认，不调用模型。'
            : '示例队列：会客厅、餐厅、厨房、品茗区。未生成实际图片。',
      });
      return;
    }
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
    q = qs[step];
  const valid = (v?: string) => !!v?.trim() && !/^(暂不确定|不知道|不清楚|待确认)$/.test(v.trim());
  const confirming = p?.phase === 'confirm',
    reading = p?.phase === 'reading';
  const activeStage =
    !p?.sheet || reading || p.retryPhase === 'reading'
      ? 0
      : p.phase === 'done' || (p.approved && p.phase === 'blocked' && !p.retryPhase)
        ? 3
        : p.approved
          ? 2
          : 1;
  const scanning = !!reading || desk.busy;
  if (!id && !demo) return <DesignerUploadDesk {...desk} scanning={scanning} />;
  const sidebar = (
    <>
      <div className="paneltitle">
        <h2>{confirming ? '核对布局疑点' : '状态预览'}</h2>
        <span className="pill">
          {demo ? '示例' : confirming && q ? `${step + 1} / ${qs.length}` : '当前项目'}
        </span>
      </div>
      <p className="reportl">当前风格 · {p?.style || '读取中'}</p>
      {confirming ? (
        <>
          {p.confirmedNotes?.map((note) => (
            <p key={note}>{note}</p>
          ))}
          {q ? (
            <div
              key={q.id}
              className={'dp-slide ' + (back ? 'back' : '')}
              onTouchStart={(e) => {
                touchX.current = e.touches[0].clientX;
              }}
              onTouchEnd={(e) => {
                if (touchX.current === null) return;
                const dx = e.changedTouches[0].clientX - touchX.current;
                touchX.current = null;
                if (dx > 65 && step > 0) toStep(step - 1);
                if (dx < -65 && valid(answers[q.id]) && step + 1 < qs.length) toStep(step + 1);
              }}
            >
              <fieldset>
                <legend>
                  {q.id} · {q.label}
                </legend>
                <p>{q.fact}</p>
                {q.choices.map((c) => (
                  <button
                    type="button"
                    className="dp-choice"
                    aria-pressed={answers[q.id] === c}
                    key={c}
                    onClick={() => answer({ ...answers, [q.id]: c })}
                  >
                    {c}
                  </button>
                ))}
                <input
                  aria-label={q.label}
                  maxLength={240}
                  value={answers[q.id] || ''}
                  placeholder="选择上方选项，或填写实际做法"
                  onChange={(e) => answer({ ...answers, [q.id]: e.target.value })}
                />
              </fieldset>
            </div>
          ) : (
            <p>没有识别出关键疑点，请确认空间清单。</p>
          )}
        </>
      ) : (
        <>
          <p role="status">{p?.message || '正在读取项目…'}</p>
          {p && (
            <ol className="timeline">
              {['识读原图', '生成并确认鸟瞰', '逐房出图', '整理全屋汇报'].map((label, i) => (
                <li
                  key={label}
                  className={
                    'step ' + (i === activeStage ? 'current' : i < activeStage ? 'done' : '')
                  }
                >
                  <i className="node" />
                  {label}
                </li>
              ))}
            </ol>
          )}
        </>
      )}
      {rooms.length > 0 && (
        <details className="dp-rooms">
          <summary>识别空间及依据（{rooms.length}）</summary>
          {rooms.map((r) => (
            <p key={r.id}>
              {confirming ? (
                <input
                  aria-label={'修订空间 ' + r.id}
                  maxLength={80}
                  value={roomNames[r.id] ?? r.label}
                  onChange={(e) => setRoomNames({ ...roomNames, [r.id]: e.target.value })}
                />
              ) : (
                <b>{r.label}</b>
              )}{' '}
              {r.fact}
            </p>
          ))}
        </details>
      )}
      {confirming && (
        <div className="dp-nav">
          {step > 0 && (
            <button className="btn" onClick={() => toStep(step - 1)}>
              上一题
            </button>
          )}
          {step < qs.length - 1 ? (
            <button
              className="btn primary"
              disabled={!valid(answers[q.id])}
              onClick={() => toStep(step + 1)}
            >
              下一题
            </button>
          ) : (
            <button
              className="btn primary"
              disabled={sending || qs.some((item) => !valid(answers[item.id]))}
              onClick={() => void act('confirm', { answers, roomNames })}
            >
              确认布局并生成鸟瞰
            </button>
          )}
        </div>
      )}
      {p?.phase === 'blocked' && p.retryPhase && (
        <button className="btn primary" disabled={sending} onClick={() => void act('retry', {})}>
          重试当前步骤
        </button>
      )}
      {demo && p?.phase === 'decision' && (
        <button className="btn" onClick={() => void act('approve', {})}>
          模拟确认，查看逐房队列
        </button>
      )}
      {rooms
        .filter((r) => p?.roomIssues?.[r.id])
        .map((r) => (
          <p key={r.id}>
            {r.label}：{p?.roomIssues?.[r.id]}
          </p>
        ))}
      {error && (
        <p role="alert">
          {error}{' '}
          <button
            className="btn"
            onClick={() => {
              setError('');
              refresh((x) => x + 1);
            }}
          >
            刷新状态
          </button>
        </p>
      )}
    </>
  );
  const board = (
    <div className="dp-source-wrap">
      {demo || desk.preview ? (
        <img src={demo ? '/designer-demo-plan.svg' : desk.preview} alt="当前版本平面方案图" />
      ) : (
        <Asset path={`/${id}/image/source`} alt="当前版本平面方案图" />
      )}
      {confirming && q && (
        <span className="dp-pin" style={{ left: `${q.x * 100}%`, top: `${q.y * 100}%` }}>
          {q.id}
        </span>
      )}
    </div>
  );
  return (
    <DesignerUploadDesk
      {...desk}
      file={demo ? null : desk.file}
      busy={sending || (!error && (!p || ['reading', 'bird', 'rooms'].includes(p.phase)))}
      heading={demo ? '示例模式 · 不调用模型' : p?.phase === 'done' ? '已完成出图' : '方案工作台'}
      onReset={reset}
      scanning={scanning}
      board={board}
      sidebar={sidebar}
      results={
        p && (
          <ResultViewer
            project={p}
            sending={sending}
            act={act}
            reload={() => refresh((x) => x + 1)}
          />
        )
      }
      report={
        !!p?.approved &&
        (p.phase === 'done' || (p.phase === 'blocked' && !p.retryPhase)) &&
        p.candidates.length > 0 && (
          <DesignerReport
            key={p.id + ':' + p.candidates.map((c) => c.image).join(':')}
            project={p}
          />
        )
      }
    />
  );
}
