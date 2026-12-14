import DesignerUploadDesk from './DesignerUploadDesk';
import DesignerRun, {
  createDesignerProject,
  rememberedDesignerProject,
  forgetDesignerProject,
} from './DesignerRun';
import { useEffect, useRef, useState } from 'react';
import { ArrowRight, Check, FileImage, Layers } from 'lucide-react';
import { templates } from '../features/styleLibrary/inspirationTemplates';
import { catalogDirections } from '../features/styleLibrary/catalogDirections';
import './DesignerPlanPage.css';

const styles = [
  ...templates.map((t) => ({
    id: t.id,
    name: t.style,
    image: t.thumbnail || t.image,
    note: t.prompt || t.analysis,
  })),
  ...Object.entries(catalogDirections)
    .filter(([key]) => !templates.some((t) => t.styleKey === key))
    .map(([id, [name, note]]) => ({ id, name, image: '', note })),
];
const stages = ['图纸与风格', '集中核图', '鸟瞰确认', '逐房出图'];
const steps = [
  '上传最终方案图，选择风格',
  '仅确认影响布局的关键疑点',
  '先核结构，再锁定全屋鸟瞰',
  '按队列逐间复核，无需点选',
];
type Phase = 0 | 1 | 2 | 3;
function Diagram({ marked = false }: { marked?: boolean }) {
  return (
    <svg
      className="dp-diagram"
      role="img"
      aria-label="示意平面：左侧餐厨，右侧客厅和品茗区；非识别结果"
      viewBox="0 0 400 210"
    >
      <g fill="#e7ecdf" stroke="#35534a" strokeWidth="4">
        <path d="M24 30H370V180H24Z" />
        <path
          d="M24 112H105 M142 112H184V30 M184 112V151 M184 173V180 M299 30V81 M299 133V180"
          fill="none"
        />
      </g>
      <g fill="none" stroke="#829780" strokeWidth="2">
        <circle cx="99" cy="72" r="24" />
        <rect x="213" y="47" width="60" height="22" rx="3" />
        <rect x="319" y="79" width="30" height="57" rx="3" />
      </g>
      <g fill="#385249" fontSize="12" textAnchor="middle">
        <text x="99" y="76">
          餐厅
        </text>
        <text x="103" y="151">
          厨房
        </text>
        <text x="242" y="113">
          会客厅
        </text>
        <text x="335" y="157">
          品茗区
        </text>
      </g>
      {marked && (
        <g fill="#a7472b">
          {[
            [125, 111, 'A'],
            [299, 105, 'B'],
          ].map(([x, y, k]) => (
            <g key={k}>
              <circle cx={x} cy={y} r="12" />
              <text x={x} y={Number(y) + 4} fill="white" fontSize="12" textAnchor="middle">
                {k}
              </text>
            </g>
          ))}
        </g>
      )}
    </svg>
  );
}
export default function DesignerPlanPage() {
  const [file, setFile] = useState<File | null>(null),
    [url, setUrl] = useState(''),
    [error, setError] = useState('');
  const [styleId, setStyle] = useState(styles[0].id),
    [phase, setPhase] = useState<Phase>(0),
    [demo, setDemo] = useState(false);
  const [answers, setAnswers] = useState(['', '']);
  const [liveId, setLiveId] = useState(rememberedDesignerProject),
    [starting, setStarting] = useState(false);
  const startLock = useRef(false);
  async function start() {
    if (!file || startLock.current) return;
    startLock.current = true;
    setStarting(true);
    setError('');
    try {
      setLiveId(await createDesignerProject(file, style.name, style.note));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      startLock.current = false;
      setStarting(false);
    }
  }
  const style = styles.find((s) => s.id === styleId)!;
  useEffect(() => {
    if (!file) {
      setUrl('');
      return;
    }
    const src = URL.createObjectURL(file);
    setUrl(src);
    return () => URL.revokeObjectURL(src);
  }, [file]);
  function choose(f?: File) {
    if (!f) return;
    if (!['image/png', 'image/jpeg'].includes(f.type) || f.size > 24 * 1024 * 1024) {
      setError('请选择 24 MB 以内的 JPG 或 PNG 图片。');
      return;
    }
    setError('');
    setFile(f);
    setDemo(false);
    setPhase(0);
    setAnswers(['', '']);
  }
  function example() {
    setDemo(true);
    setAnswers(['', '']);
    setPhase(1);
    setError('');
  }
  if (!liveId && phase === 0)
    return (
      <DesignerUploadDesk
        file={file}
        preview={url}
        error={error}
        busy={starting}
        styles={styles}
        style={style}
        choose={choose}
        select={setStyle}
        start={() => void start()}
        example={example}
        invalid={() => {
          setFile(null);
          setError('无法读取这张图片，请重新导出 PNG 或 JPG。');
        }}
      />
    );
  return (
    <section className="dp-shell">
      <header className="dp-hero">
        <div>
          <small>AI 创作　/　方案工作台</small>
          <h1>设计师方案图</h1>
          <p>保留设计师定下的布局，从全屋鸟瞰到逐房效果图。</p>
        </div>
        <span>{demo ? '示例模式 · 不调用模型' : '原图优先 · AI 辅助出图'}</span>
      </header>
      {liveId ? (
        <DesignerRun
          key={liveId}
          id={liveId}
          reset={() => {
            forgetDesignerProject();
            setLiveId(null);
            setPhase(0);
            setDemo(false);
          }}
        />
      ) : (
        <div className="dp-grid">
          <section className="dp-panel">
            <div className="dp-label">DESIGN SHEET　/　0{phase + 1}</div>
            <h2>{stages[phase]}</h2>
            <>
              <small className="dp-tag">
                {demo ? '流程示例 · 非模型输出' : '本地文件 · 未提交识别'}　/　{style.name}
              </small>
              {phase === 1 &&
                (demo ? (
                  <>
                    <Diagram marked />
                    <p>示例疑点已标在平面上。只需核对影响门窗和连通关系的内容。</p>
                    {['A · 厨房与餐厅之间是什么开口？', 'B · 会客厅与品茗区是否分隔？'].map(
                      (label, i) => (
                        <fieldset className="dp-question" key={label}>
                          <legend>{label}</legend>
                          {[
                            ...(i === 0 ? ['推拉门', '无门扇敞口'] : ['完全敞开', '固定玻璃隔断']),
                            '暂不确定',
                          ].map((v) => (
                            <label key={v}>
                              <input
                                type="radio"
                                name={`dp-q${i}`}
                                checked={answers[i] === v}
                                onChange={() =>
                                  setAnswers((old) => old.map((x, j) => (i === j ? v : x)))
                                }
                              />
                              {v}
                            </label>
                          ))}
                        </fieldset>
                      ),
                    )}
                    <button
                      className="dp-primary"
                      disabled={!answers.every((v) => v && v !== '暂不确定')}
                      onClick={() => setPhase(2)}
                    >
                      确认示例布局 <ArrowRight size={16} />
                    </button>
                  </>
                ) : (
                  <>
                    {url && <img className="dp-plan" alt="待核对的原图" src={url} />}
                    <h3>等待接入户型识别</h3>
                    <p>
                      接入后，仅在原图存在关键歧义时显示带局部标记的问题。本页不会为你的图纸编造识别结果。
                    </p>
                    <button onClick={example}>用示例体验后续步骤</button>
                  </>
                ))}
              {phase === 2 && (
                <>
                  <div className="dp-placeholder">
                    <Layers />
                    <h3>全屋鸟瞰待审区</h3>
                    <p>真实首件将在这里与原图对照；当前没有生成图片。</p>
                  </div>
                  <p>
                    示例已确认：厨餐之间为{answers[0]}，会客厅与品茗区为{answers[1]}。
                  </p>
                  <button className="dp-primary" onClick={() => setPhase(3)}>
                    模拟确认，查看逐房队列 <ArrowRight size={16} />
                  </button>
                </>
              )}
              {phase === 3 && (
                <>
                  <p>真实任务会在鸟瞰通过后按顺序出图，无需逐个选择空间。</p>
                  <ul className="dp-queue">
                    {['会客厅', '餐厅', '厨房', '品茗区'].map((r, i) => (
                      <li key={r}>
                        <small>0{i + 1}</small>
                        <b>{r}</b>
                        <span>示例 · 未运行</span>
                      </li>
                    ))}
                  </ul>
                </>
              )}
              <div className="dp-actions">
                <button
                  onClick={() => {
                    setPhase(0);
                    setDemo(false);
                  }}
                >
                  返回图纸与风格
                </button>
              </div>
            </>
          </section>
          <aside className="dp-panel dp-aside">
            <div className="dp-label">WORKFLOW　/　04</div>
            <h2>方案出图流程</h2>
            <ol>
              {stages.map((s, i) => (
                <li key={s} aria-current={phase === i ? 'step' : undefined}>
                  <i>{i < phase ? <Check size={15} /> : String(i + 1).padStart(2, '0')}</i>
                  <div>
                    <b>{s}</b>
                    <small>{steps[i]}</small>
                  </div>
                </li>
              ))}
            </ol>
            <div className="dp-note">
              <FileImage size={18} />
              <div>
                <b>以原方案为准</b>
                <p>
                  风格不改结构。鸟瞰有偏差先自动返修。返修后，可使用当前鸟瞰继续出图，也可上传人工修改稿。
                </p>
              </div>
            </div>
          </aside>
        </div>
      )}
    </section>
  );
}
