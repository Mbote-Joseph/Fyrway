import type { ReqPriority, ReqReviewStatus } from '../../../../core/model/types';

export const PRIORITY_LABEL: Record<ReqPriority, string> = { must: 'Must', should: 'Should', could: 'Could', wont: "Won't" };
export const REVIEW_LABEL: Record<ReqReviewStatus, string> = {
  draft: 'Draft',
  in_review: 'In review',
  approved: 'Approved',
  changed: 'Changed',
  rejected: 'Rejected',
};
export const REVIEW_CHIP: Record<ReqReviewStatus, string> = {
  draft: 'planned',
  in_review: 'in-progress',
  approved: 'done',
  changed: 'due-soon',
  rejected: 'blocked',
};

