import { useState } from 'react';
import { hasStructureError, isReviewAccepted, reviewLabel, reviewLabels, type StructureReview } from '../features/designQuality/structureReview';
import './StructureReviewPanel.css';

export default function StructureReviewPanel({ review, onConfirm, disabled = false, conceptOnly = false }: {
  review?: StructureReview;
  onConfirm?: () => Promise<void>;
  disabled?: boolean;
  conceptOnly?: boolean;
}) {
  const [checked, setChecked] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const accepted = isReviewAccepted(review);
  const failed = hasStructureError(review);
  return <section className={`structure-review-panel ${accepted ? 'accepted' : failed ? 'rejected' : 'pending'}`} aria-label="图片结构验收">
    <strong>{reviewLabel(review)}</strong>
    <p>{review?.note || '这张图片没有完整的结构复核记录，请对照原始户型检查。'}</p>
    {!!review?.correctionAttempts && <small>已自动纠正一次{review.originalIssues?.length ? `：${review.originalIssues.join('；')}` : ''}</small>}
    {!accepted && review?.checks && <ul>{review.checks.filter(check => check.status !== 'pass').map(check => <li key={check.key}>{reviewLabels[check.key]}：{check.evidence}</li>)}</ul>}
    {!accepted && <p>{conceptOnly ? '自动复核意见供参考，图片已纳入概念汇报，无需逐张确认。' : failed ? '存在明确结构错误，不纳入正式汇报。请修改后重新复核。' : '尚未纳入正式汇报。请切换原始户型或对比视图，核对以上问题。'}</p>}
    {!conceptOnly && !accepted && !failed && onConfirm && <>
      <label><input type="checkbox" checked={checked} disabled={disabled || saving} onChange={event => setChecked(event.target.checked)} />我已对照原图核对以上问题，确认没有明显结构错误</label>
      <button type="button" disabled={!checked || disabled || saving} onClick={async () => {
        setSaving(true); setError('');
        try { await onConfirm(); setChecked(false); } catch (cause) { setError(cause instanceof Error ? cause.message : '确认保存失败，请重试。'); }
        finally { setSaving(false); }
      }}>{saving ? '正在保存确认…' : '确认并允许纳入汇报'}</button>
    </>}
    {error && <p role="alert">{error}</p>}
  </section>;
}
