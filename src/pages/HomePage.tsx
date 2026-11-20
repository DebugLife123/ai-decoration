import { prepareInspirationPlan } from '../services/inspirationPlan';
import { listPublicSubmissions, submissionImageUrl, uploadSubmission } from '../services/inspirationSubmissions';
import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useAppStore } from '../stores/appStore';
import BrandLoading from '../components/BrandLoading';
import heroImage from '../assets/generated/hero-home.png';
import { existingTemplates, templates, type InspirationTemplate } from '../features/styleLibrary/inspirationTemplates';
import { compressImageFile, reviewShowcaseImage, type UserShowcase } from '../services/showcases';
import './HomePage.css';

function Icon({ name }: { name: 'arrow' | 'upload' | 'file' | 'spark' | 'check' | 'grid' | 'close' }) {
  const paths = {
    arrow: <><path d="M5 12h14M13 6l6 6-6 6" /></>, upload: <><path d="M12 16V4m0 0L7 9m5-5 5 5" /><path d="M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4" /></>, file: <><path d="M6 3h8l4 4v14H6z" /><path d="M14 3v5h5M9 13h6M9 17h5" /></>, spark: <path d="m12 3 1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8L12 3Z" />, check: <path d="m5 12 4 4L19 6" />, grid: <><rect x="4" y="4" width="6" height="6" rx="1" /><rect x="14" y="4" width="6" height="6" rx="1" /><rect x="4" y="14" width="6" height="6" rx="1" /><rect x="14" y="14" width="6" height="6" rx="1" /></>, close: <path d="m6 6 12 12M18 6 6 18" />,
  };
  return <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">{paths[name]}</svg>;
}

function showcaseToTemplate(showcase: UserShowcase): InspirationTemplate {
  return {
    id: `user-${showcase.id}`, title: showcase.title, category: '用户分享', style: showcase.style, styleKey: templates.find(t => t.style === showcase.style || t.tags.includes(showcase.style))?.styleKey ?? 'modern',
    tags: [showcase.style, '用户分享'], image: showcase.imageDataUrl,
    analysis: showcase.description || '来自用户的真实装修方案分享。',
    ruleItems: [], palette: [], materials: [], prompt: '', isUserShowcase: true,
  };
}

export default function HomePage({ isInspirationPage = false }: { isInspirationPage?: boolean }) {
  const navigate = useNavigate();
  const location = useLocation();
  const isAuthenticated = useAppStore((state) => Boolean(state.authSession));
  const requireLogin = () => {
    if (isAuthenticated) return true;
    navigate(`/login?next=${encodeURIComponent(location.pathname + location.search + location.hash)}`);
    return false;
  };

  const [isEntering, setIsEntering] = useState(false);
  const [activeCategory, setActiveCategory] = useState('全部');
  const [query, setQuery] = useState('');
  const [detailTemplate, setDetailTemplate] = useState<InspirationTemplate | null>(null);
  const similarInput = useRef<HTMLInputElement>(null);
  const similarTemplate = useRef<InspirationTemplate | null>(null);
  const [uploadIssue, setUploadIssue] = useState('');
  const [userShowcases, setUserShowcases] = useState<UserShowcase[]>([]);
  useEffect(() => {
    if (!isInspirationPage) return;
    let active = true;
    listPublicSubmissions().then(items => {
      if (active) setUserShowcases(items.filter(item => item.images.length).map(item => ({ id: item.id, title: item.title, style: item.style, description: item.description || '', imageDataUrl: submissionImageUrl(item.id, item.images[0].id), authorId: '', authorName: item.companyName || '用户', createdAt: item.createdAt })));
    }).catch(() => { if (active) setPublishError('暂时无法加载审核通过的投稿'); });
    return () => { active = false; };
  }, [isInspirationPage]);
  const [publishOpen, setPublishOpen] = useState(false);
  const [publishTitle, setPublishTitle] = useState('');
  const [publishStyle, setPublishStyle] = useState('现代简约');
  const [publishDescription, setPublishDescription] = useState('');
  const [publishImage, setPublishImage] = useState('');
  const [publishError, setPublishError] = useState('');
  const [publishing, setPublishing] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const publishFileRef = useRef<HTMLInputElement>(null);
  const allTemplates = [...templates, ...userShowcases.map(showcaseToTemplate)];
  const publishStyleOptions = [...new Set(templates.map((template) => template.style))];
  const categories = ['全部', ...new Set(allTemplates.map((template) => template.style))];
  const visibleTemplates = allTemplates.filter((template) => activeCategory === '全部' || template.style === activeCategory).filter((template) => `${template.title} ${template.style} ${template.tags.join(' ')} ${template.materials.join(' ')}`.toLowerCase().includes(query.trim().toLowerCase()));
  useEffect(() => {
    if (!detailTemplate && !publishOpen) return;
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === 'Escape') { setDetailTemplate(null);  setPublishOpen(false); } };
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden'; window.addEventListener('keydown', onKeyDown);
    return () => { document.body.style.overflow = overflow; window.removeEventListener('keydown', onKeyDown); };
  }, [detailTemplate, publishOpen]);
  const enterWorkspace = () => { if (requireLogin()) navigate('/workspace'); };
  const choosePlan = (template: InspirationTemplate) => {
    if (!requireLogin() || isEntering) return;
    similarTemplate.current = template;
    setUploadIssue(''); similarInput.current?.click();
  };
  const startSimilar = async (file?: File) => {
    const template = similarTemplate.current;
    if (!file || !template || isEntering) return;
    setDetailTemplate(null); setIsEntering(true);
    try {
      const upload = await prepareInspirationPlan(file, template.referenceAssetId ? undefined : template.image);
      const params = new URLSearchParams({ upload, source: 'floorplan', style: template.styleKey, template: template.id });
      if (template.isUserShowcase) params.set('brief', `${template.title}。${template.analysis}`.slice(0, 420));
      navigate(`/workspace?${params}`);
    } catch (error) { setIsEntering(false); setUploadIssue(error instanceof Error ? error.message : '无法读取图纸，请重试。'); }
  };
  const resetPublish = () => { setPublishOpen(false); setPublishTitle(''); setPublishDescription(''); setPublishImage(''); setPublishError(''); setPublishing(false); setReviewing(false); };
  const pickPublishImage = async (file?: File) => {
    if (!file) return;
    setPublishing(true); setPublishError(''); setPublishImage(''); setReviewing(false);
    let image = '';
    try { image = await compressImageFile(file); setPublishImage(image); } catch (error) { setPublishError(error instanceof Error ? error.message : '图片处理失败'); setPublishing(false); return; }
    setPublishing(false); setReviewing(true);
    try {
      const review = await reviewShowcaseImage(image);
      if (review.category === 'floorplan') setPublishError(''); // 户型图与实景图均允许
    } catch (error) {
      setPublishImage('');
      setPublishError(error instanceof Error ? error.message : '图片审查失败，请稍后重试。');
    } finally { setReviewing(false); }
  };
  const submitPublish = async () => {
    if (!requireLogin()) return;
    if (reviewing || publishing) { setPublishError('图片审查中，请稍候。'); return; }
    if (!publishTitle.trim()) { setPublishError('请填写方案标题。'); return; }
    if (!publishImage) { setPublishError('请上传一张方案效果图。'); return; }
    setPublishing(true);
    try {
      const blob = await (await fetch(publishImage)).blob();
      const image = new File([blob], 'design.jpg', { type: blob.type });
      await uploadSubmission({ title: publishTitle.trim(), style: publishStyle, description: publishDescription, area: '', images: [image] });
      navigate('/inspiration/submissions');
      resetPublish();
    } catch (error) {
      setPublishing(false); setPublishError(error instanceof Error ? error.message : '投稿失败，请稍后重试。');
    }
  };
  const removeShowcase = (template: InspirationTemplate) => {
    if (!template.isUserShowcase) return;
    navigate('/inspiration/submissions');
  };
  return <div className={`home-page ${isInspirationPage ? 'inspiration-page' : 'landing-page'}`}>
    {isEntering && <BrandLoading />}
    <input hidden ref={similarInput} type="file" accept="image/jpeg,image/png,image/webp" onChange={e => { const file = e.target.files?.[0]; e.target.value = ''; void startSimilar(file); }} />
    {uploadIssue && <p role="alert">{uploadIssue}</p>}
    <header className="home-topbar"><div className="home-status"><span className="online-dot" />设计风格模板</div><button type="button" onClick={() => enterWorkspace()} className="topbar-workspace" disabled={isEntering}><Icon name="grid" />进入工作台</button></header>
    <main className="home-content">
      {!isInspirationPage && <><section className="home-hero"><div className="hero-copy"><span className="eyebrow">JianYiZhuang / PERSONAL DESIGN TOOL</span><h1>把一张图纸，<br /><em>变成家的样子。</em></h1><p>上传户型图片，选定设计方向，生成全屋装修效果方案。</p><div className="hero-actions"><button type="button" onClick={() => enterWorkspace()} className="primary-action" disabled={isEntering}><Icon name="upload" />开始设计<Icon name="arrow" /></button><button type="button" className="secondary-action" onClick={() => navigate('/inspiration')}>浏览全屋风格 <Icon name="arrow" /></button></div><div className="hero-notes"><span><Icon name="check" />现代简约</span><span><Icon name="check" />宋式美学</span><span><Icon name="check" />小美风格</span></div></div><div className="hero-visual"><div className="hero-image-wrap"><img src={heroImage} alt="室内设计效果参考" /></div><div className="hero-caption"><span className="caption-number">AI</span><span><strong>从真实户型出发</strong><small>风格模板可复用</small></span></div></div></section><section className="featured-section"><div className="section-heading"><div><span className="eyebrow">CURATED DESIGN STYLES</span><h2>精选风格方案</h2><p>基于资料库参考提炼，并通过生图验证。</p></div><button type="button" className="featured-more" onClick={() => navigate('/inspiration')}>进入灵感广场 <Icon name="arrow" /></button></div><div className="featured-grid">{existingTemplates.map((template, index) => <article className="featured-card" key={template.id}><div className="featured-visual"><button type="button" className="featured-card-image" onClick={() => navigate('/inspiration')}><img src={template.image} alt={`${template.style}效果图`} /><span>风格方案 · 0{index + 1}</span></button><button type="button" className="featured-upload" onClick={() => choosePlan(template)}><Icon name="upload" /><span>以此为参考</span></button></div><div className="featured-card-copy"><div><small>全屋 / {template.style}</small><h3>{template.title}</h3></div></div></article>)}</div></section></>}
      {isInspirationPage && <section className="inspiration-section" id="inspiration"><div className="section-heading"><div><span className="eyebrow">INSPIRATION SQUARE</span><h2>灵感广场</h2><p>点击生同款，上传户型图后按所选风格直接生成，按识别和出图结果计费。</p></div><div className="inspiration-summary"><span><strong>{templates.length}</strong>套风格模板</span><span><strong>{userShowcases.length}</strong>套用户方案</span><button type="button" className="publish-showcase-button" onClick={() => { if (requireLogin()) setPublishOpen(true); }}>+ 发布我的方案</button></div></div><div className="reference-toolbar"><div className="reference-filters" role="tablist" aria-label="风格分类">{categories.map((category) => <button type="button" role="tab" aria-selected={activeCategory === category} className={activeCategory === category ? 'active' : ''} key={category} onClick={() => setActiveCategory(category)}>{category}</button>)}</div><label className="reference-search"><span>搜索</span><input aria-label="搜索风格或材质" placeholder="搜索风格或材质" value={query} onChange={(event) => setQuery(event.target.value)} /></label></div><div className="reference-meta"><span>共 {visibleTemplates.length} 套风格方案</span><span>查看风格细节，或基于户型生成方案</span></div><div className="reference-grid">{visibleTemplates.map((template) => <article className="reference-card" key={template.id}><button type="button" className="reference-card-open" onClick={() => setDetailTemplate(template)}><span className="reference-image"><img src={template.thumbnail ?? template.image} alt={`${template.style}参考图`} loading="lazy" />{template.isUserShowcase && <span className="reference-user-badge">用户分享</span>}<span className="reference-category">{template.category}</span><span className="reference-hover-copy">查看方案详情</span></span><span className="reference-copy"><strong>{template.title}</strong><small>{template.style}</small><Icon name="arrow" /></span></button><div className="similar-card-footer"><small>{template.style}</small><button type="button" disabled={isEntering} aria-label={`生同款：${template.title}`} onClick={() => choosePlan(template)}>生同款 <Icon name="arrow" /></button></div></article>)}</div>{visibleTemplates.length === 0 && <p className="reference-empty">没有匹配的全屋风格，请调整搜索或分类。</p>}</section>}
      <footer className="home-footer"><span>简易装 / JianYiZhuang</span><span>AI 效果用于设计沟通，不作为施工图纸</span></footer>
    </main>
    {isInspirationPage && detailTemplate && <div className="home-modal-backdrop" role="presentation" onMouseDown={() => setDetailTemplate(null)}><section className="inspiration-modal detail-modal" role="dialog" aria-modal="true" aria-labelledby="detail-title" onMouseDown={(event) => event.stopPropagation()}><button type="button" className="modal-close" onClick={() => setDetailTemplate(null)} aria-label="关闭详情"><Icon name="close" /></button><div className="modal-image"><img src={detailTemplate.image} alt={`${detailTemplate.style}效果图`} /><div className="modal-image-caption"><span>{detailTemplate.category}</span><strong>{detailTemplate.style}</strong></div></div><div className="modal-content"><div className="modal-kicker">DESIGN REFERENCE / {detailTemplate.category}</div><h2 id="detail-title">{detailTemplate.title}</h2><div className="modal-subline"><span>{detailTemplate.style}</span></div><div className="detail-section"><span className="detail-label">设计分析</span><p>{detailTemplate.analysis}</p></div>{!detailTemplate.isUserShowcase && <><div className="detail-section"><span className="detail-label">设计规范</span><div className="detail-rules">{detailTemplate.ruleItems.map((item) => <div className="detail-rule" key={item.label}><strong>{item.label}</strong><span>{item.value}</span></div>)}</div></div><div className="detail-section detail-section-inline"><div><span className="detail-label">色彩建议</span><div className="detail-palette">{detailTemplate.palette.map((item, index) => <span key={item}><i className={`palette-swatch swatch-${index}`} style={detailTemplate.paletteColors ? { background: detailTemplate.paletteColors[index] } : undefined} />{item}</span>)}</div></div><div><span className="detail-label">材质建议</span><div className="detail-tags">{detailTemplate.materials.map((item) => <span key={item}>{item}</span>)}</div></div></div><details className="template-prompt"><summary>查看完整风格提示词</summary><textarea aria-label="完整风格提示词" value={detailTemplate.prompt} readOnly rows={8} /></details></>}<div className="modal-actions">{detailTemplate.isUserShowcase ? <button type="button" className="modal-danger-button" onClick={() => { if (requireLogin()) removeShowcase(detailTemplate); }}>删除这条分享</button> : null}<button type="button" className="modal-primary-button" onClick={() => choosePlan(detailTemplate)}>生同款 <Icon name="arrow" /></button></div></div></section></div>}
    {publishOpen && <div className="home-modal-backdrop" role="presentation" onMouseDown={resetPublish}><section className="inspiration-modal config-modal publish-modal" role="dialog" aria-modal="true" aria-labelledby="publish-title" onMouseDown={(event) => event.stopPropagation()}><button type="button" className="modal-close" onClick={resetPublish} aria-label="关闭发布窗口"><Icon name="close" /></button><div className="config-heading"><span className="eyebrow">SHARE YOUR DESIGN</span><h2 id="publish-title">发布我的装修方案</h2><p>仅支持家居实景、装修效果图或户型图。上传后 AI 会自动初审，无关图片将被拒绝。</p></div>{publishError && <p className="publish-error" role="alert">{publishError}</p>}<div className="publish-form"><label className="publish-field">方案标题<input value={publishTitle} onChange={(event) => setPublishTitle(event.target.value)} maxLength={30} placeholder="例如：89㎡ 奶油风两居" /></label><label className="publish-field">风格分类<select value={publishStyle} onChange={(event) => setPublishStyle(event.target.value)}>{publishStyleOptions.map((style) => <option key={style} value={style}>{style}</option>)}</select></label><label className="publish-field">方案说明<textarea value={publishDescription} onChange={(event) => setPublishDescription(event.target.value)} rows={3} maxLength={200} placeholder="面积、户型亮点、使用材料等（选填）" /></label><div className="publish-image-area">{publishImage ? <img src={publishImage} alt="方案效果图预览" /> : <button type="button" className="publish-upload-button" disabled={publishing || reviewing} onClick={() => publishFileRef.current?.click()}>{publishing ? '图片处理中…' : reviewing ? 'AI 审查中…' : <><Icon name="upload" />上传效果图</>}</button>}{reviewing && publishImage && <span className="publish-reviewing">AI 正在识别图片内容…</span>}<input ref={publishFileRef} type="file" accept="image/*" hidden onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ''; void pickPublishImage(file); }} /></div><div className="modal-actions"><button type="button" className="modal-primary-button" disabled={publishing || reviewing || !publishTitle.trim() || !publishImage} onClick={submitPublish}>{reviewing ? '审查中…' : '发布到灵感广场'}</button></div></div></section></div>}
  </div>;
}
