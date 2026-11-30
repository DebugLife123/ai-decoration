import { hasStructureError, unknownReview, type StructureReview } from '../src/features/designQuality/structureReview.ts';
/** Exactly one corrective image call; uncertain reviews never consume an image retry. */
export async function generateReviewedImage(
  generate: (correction?: string) => Promise<{ imageUrl: string }>,
  review: (image: string) => Promise<StructureReview>,
  onStage?: (stage: 'review' | 'correct') => void,
) {
  const initial = await generate();
  onStage?.('review');
  const first = await review(initial.imageUrl).catch(() => unknownReview());
  if (!hasStructureError(first)) return { ...initial, review: first };
  const issues = first.checks?.filter(c => c.status === 'fail').map(c => `${c.key}: ${c.evidence}`) || [first.note];
  onStage?.('correct');
  try {
    const corrected = await generate(`上次候选存在以下明确结构错误：${issues.join('；')}。请重新依据原始户型修正这些错误，其余风格要求保持不变。不得为不可见或无法判断的结构凭空增加门窗。`);
    onStage?.('review');
    const checked = await review(corrected.imageUrl).catch(() => unknownReview());
    return { ...corrected, review: { ...checked, correctionAttempts: 1, originalIssues: issues } };
  } catch {
    return { ...initial, review: { ...first, correctionAttempts: 1, originalIssues: issues, note: `${first.note} 自动纠正未完成，保留原候选供检查。` } };
  }
}
