import { useEffect, useRef, useId } from 'react';
import { ArrowRight, Check, X } from 'lucide-react';
import './FloorPlanUploadGuide.css';

function PlanExample({ furnished }: { furnished: boolean }) {
  return <svg viewBox="0 0 320 180" role="img" aria-label={furnished ? '带床、沙发和餐桌的平面家具布置示意图' : '标出墙体、门洞与窗户的原始户型结构示意图'}>
    <rect x="35" y="15" width="250" height="150" fill="#fff" />
    {furnished && <g fill="#e7edf8" stroke="#8b9bb5" strokeWidth="1.5">
      <rect x="49" y="29" width="56" height="62" rx="3" /><path d="M49 48h56" /><rect x="54" y="34" width="19" height="10" rx="2" /><rect x="79" y="34" width="19" height="10" rx="2" />
      <rect x="195" y="33" width="67" height="25" rx="4" /><path d="M201 33v19h55V33" /><rect x="212" y="69" width="34" height="19" rx="3" />
      <rect x="153" y="124" width="38" height="24" rx="4" /><path d="M160 119v-5h24v5m-24 34v5h24v-5" />
      <path d="M49 125h33v27H49z" /><ellipse cx="116" cy="146" rx="7" ry="10" />
    </g>}
    <g fill="none" stroke="#34455e" strokeWidth="5" strokeLinecap="square">
      <path d="M85 15H35v150h171m34 0h45V15h-55m-45 0h-50" />
      <path d="M139 15v70m0 30v50M35 108h65m27 0h12" />
    </g>
    <g fill="none" stroke="#7893bd" strokeWidth="1.5">
      <path d="M85 13h50v4H85zM185 13h45v4h-45z" />
      <path d="M139 85h30a30 30 0 0 1-30 30M100 108v27a27 27 0 0 0 27-27M240 165v-34a34 34 0 0 0-34 34" />
    </g>
    {!furnished && <g fill="#65758c" fontSize="12" textAnchor="middle"><text x="86" y="66">卧室</text><text x="213" y="97">客餐厅</text><text x="84" y="145">卫生间</text></g>}
  </svg>;
}

export default function FloorPlanUploadGuide({ open, hasPendingFile, onClose, onContinue }: {
  open: boolean;
  hasPendingFile: boolean;
  onClose: () => void;
  onContinue: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const descriptionId = useId();
  useEffect(() => {
    const element = dialog.current;
    if (open && !element?.open) element?.showModal();
    if (!open && element?.open) element.close();
  }, [open]);
  return <dialog ref={dialog} className="floorplan-upload-guide" aria-labelledby={titleId} aria-describedby={descriptionId}
    onCancel={event => { event.preventDefault(); onClose(); }}>
    <div className="fug-content">
      <button type="button" className="fug-close" aria-label="关闭上传引导" onClick={onClose}><X size={20} /></button>
      <p className="fug-eyebrow">上传前的小建议</p>
      <h2 id={titleId}>从一张清晰的户型图开始</h2>
      <p id={descriptionId} className="fug-intro">推荐先上传以下两类图纸，帮助识别房间、墙体与门窗。</p>
      <div className="fug-examples">
        <article className="fug-example">
          <div className="fug-drawing"><PlanExample furnished={false} /><span>类型示意</span></div>
          <div className="fug-caption"><span className="fug-number">01</span><div><h3>原始户型结构图</h3><p>开发商提供的二维户型图，清楚展示墙体、门窗和房间分隔。</p></div></div>
        </article>
        <article className="fug-example">
          <div className="fug-drawing"><PlanExample furnished /><span>类型示意</span></div>
          <div className="fug-caption"><span className="fug-number">02</span><div><h3>平面家具布置图</h3><p>带床、沙发等简单家具布置，墙体与门窗仍清晰可辨的平面图。</p></div></div>
        </article>
      </div>
      <div className="fug-tips" aria-label="图纸准备建议">
        <span><Check size={15} />单层住宅</span><span><Check size={15} />一张完整户型</span><span><Check size={15} />墙体门窗清晰</span>
      </div>
      <p className="fug-note">建议避开复杂施工叠图、多户型拼图和模糊照片。CAD / PDF 请先导出为图片。</p>
      <footer className="fug-footer"><p>JPG / PNG / WEBP<span>单张不超过 24 MB</span></p><button type="button" className="fug-continue" onClick={onContinue}>{hasPendingFile ? '使用已拖入的图纸' : '了解了，选择图纸'}<ArrowRight size={17} /></button></footer>
    </div>
  </dialog>;
}
