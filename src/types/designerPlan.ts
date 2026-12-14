export type Mark = { id: string; label: string; fact: string; x: number; y: number };
export type Question = Mark & { choices: string[] };
export type PlanSheet = { rooms: Mark[]; questions: Question[] };
export type Candidate = {
  subject: string;
  image: string;
  status: 'pass' | 'fail' | 'unknown';
  note: string;
  attempt: number;
};
export type DesignerProject = {
  id: string;
  revision: string;
  style: string;
  phase: 'reading' | 'confirm' | 'bird' | 'approve' | 'manual' | 'rooms' | 'done' | 'blocked';
  sheet?: PlanSheet;
  confirmedNotes?: string[];
  answers: Record<string, string>;
  candidates: Candidate[];
  approved?: string;
  manualReview?: { base: string; image: string; note: string; reviewer: string; at: string };
  message: string;
  source: string;
};
