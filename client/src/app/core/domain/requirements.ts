/**
 * Requirements: deterministic extraction from brief text, review findings, and
 * traceability rows (requirement → deliverable → work package → task → evidence).
 *
 * Extraction rules (no AI, works offline, same input → same output):
 *  - Bullet ("- * • +") and numbered ("1." "1)" "a.") items with 2+ words are requirements.
 *  - In plain paragraphs, each sentence containing must / shall / should / will / needs to /
 *    has to / required / requires / could / won't is a requirement.
 *  - Markdown headings and short "Heading:" lines are context, not requirements.
 *  - "Acceptance:", "Acceptance criteria:", "AC:" lines (and the bullets that follow them)
 *    and Given/When/Then lines attach acceptance criteria to the previous requirement.
 *  - Priority (MoSCoW): explicit tags win ("(Must)", "[S]", "Priority: could", "MoSCoW: W"),
 *    otherwise keywords: won't/will not/out of scope → wont; must/shall/required/critical/
 *    needs to/has to → must; should/important → should; could/may/nice to have/optional →
 *    could; default should.
 *  - Provenance is "line N" (or "page P, line N" when pages are given).
 */
import type { ReqPriority, Requirement, Task, TraceLink, UUID, WbsNode } from '../model/types';

export interface ExtractedRequirement {
  ref: string;
  title: string;
  description: string;
  priority: ReqPriority;
  acceptanceCriteria: string[];
  source: string;
  provenance: string;
  line: number;
  page?: number;
  /** Nearest preceding heading, when any. */
  section?: string;
  kind: 'bullet' | 'numbered' | 'sentence';
}

export interface ExtractOptions {
  source: string;
  /** Number used for the first ref (1 → REQ-001). */
  startIndex: number;
  /** When the text came from a paged document, extract per page for provenance. */
  pages?: { page: number; text: string }[];
}

const BULLET_RE = /^(\s*)([-*•+▪◦‣]|\d{1,3}[.)]|[a-zA-Z][.)])\s+(.*)$/;
const AC_HEADER_RE = /^\s*(?:[-*•+]\s*)?(?:acceptance(?:\s+criteria)?|ac)\s*[:\-–]\s*(.*)$/i;
const GWT_RE = /^\s*(?:[-*•+]\s*)?(given|when|then|and|but)\b\s*(.*)$/i;
const HEADING_RE = /^\s*#{1,6}\s+(.*)$/;
const KEYWORD_RE = /\b(must|shall|should|will|needs? to|has to|have to|required|requires?|could|won['’]t|will not)\b/i;
const TAG_RE = /\s*(?:\((must|should|could|won['’]?t|wont)\)|\[(m|s|c|w|must|should|could|won['’]?t|wont)\]|(?:priority|moscow)\s*[:=]\s*(must|should|could|won['’]?t|wont|m|s|c|w|high|medium|low|critical))\s*/i;

export function formatRef(n: number): string {
  return `REQ-${String(Math.max(1, Math.trunc(n))).padStart(3, '0')}`;
}

/** Next free REQ-### ref (max existing + 1; deleted refs are not reused). */
export function nextRequirementRef(existing: Pick<Requirement, 'ref'>[]): string {
  let max = 0;
  for (const r of existing) {
    const m = /^REQ-(\d+)$/i.exec(r.ref.trim());
    if (m) max = Math.max(max, Number(m[1]));
  }
  return formatRef(max + 1);
}

function tagPriority(raw: string): ReqPriority | null {
  const v = raw.toLowerCase().replace(/['’]/g, '');
  if (v === 'm' || v === 'must' || v === 'critical' || v === 'high') return 'must';
  if (v === 's' || v === 'should' || v === 'medium') return 'should';
  if (v === 'c' || v === 'could' || v === 'low') return 'could';
  if (v === 'w' || v === 'wont') return 'wont';
  return null;
}

/** MoSCoW priority from tags or keywords (see header). */
export function detectPriority(text: string): ReqPriority {
  const tag = TAG_RE.exec(text);
  if (tag) {
    const p = tagPriority(tag[1] ?? tag[2] ?? tag[3] ?? '');
    if (p) return p;
  }
  const t = text.toLowerCase();
  if (/\b(won['’]t|will not|wont|out of scope|not in scope|not required)\b/.test(t)) return 'wont';
  if (/\b(must|shall|required|requires?|critical|mandatory|needs? to|has to|have to)\b/.test(t)) return 'must';
  if (/\b(should|important|expected to)\b/.test(t)) return 'should';
  if (/\b(could|may|nice[- ]to[- ]have|optional|if time allows|ideally)\b/.test(t)) return 'could';
  return 'should';
}

function cleanItem(text: string): string {
  return text
    .replace(TAG_RE, ' ')
    .replace(/\*\*|__|`/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[;,]$/, '');
}

function titleFrom(text: string): string {
  const t = text.replace(/[.!]+$/, '');
  if (t.length <= 120) return t;
  const cut = t.slice(0, 119);
  const sp = cut.lastIndexOf(' ');
  return `${(sp > 60 ? cut.slice(0, sp) : cut).trimEnd()}…`;
}

function splitSentences(line: string): string[] {
  return line
    .split(/(?<=[.!?])\s+(?=[A-Z0-9"“(])/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function isHeadingLine(line: string): string | null {
  const h = HEADING_RE.exec(line);
  if (h) return (h[1] ?? '').replace(/#+\s*$/, '').trim();
  const t = line.trim();
  if (/^[^.!?]{1,60}:$/.test(t) && !AC_HEADER_RE.test(t)) return t.slice(0, -1).trim();
  if (t.length <= 60 && /^[A-Z0-9][A-Z0-9 &/-]{2,}$/.test(t) && !/[a-z]/.test(t)) return t;
  return null;
}

/** Deterministic requirement extraction (see header for rules). */
export function extractRequirements(text: string, opts: ExtractOptions): ExtractedRequirement[] {
  const out: ExtractedRequirement[] = [];
  const parts = opts.pages?.length ? opts.pages.map((p) => ({ page: p.page as number | undefined, text: p.text })) : [{ page: undefined, text }];
  for (const part of parts) extractPart(part.text, part.page, opts, out);
  return out;
}

function extractPart(text: string, page: number | undefined, opts: ExtractOptions, out: ExtractedRequirement[]): void {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  let section: string | undefined;
  let last: ExtractedRequirement | null = null;
  let lastIndent = -1;
  /** Set after an "Acceptance:" header with no inline text: following bullets are criteria. */
  let acMode: { indent: number } | null = null;
  let gwt: string | null = null;

  const flushGwt = () => {
    if (gwt && last) last.acceptanceCriteria.push(gwt);
    gwt = null;
  };
  const push = (body: string, lineNo: number, kind: ExtractedRequirement['kind'], indent: number) => {
    const cleaned = cleanItem(body);
    if (cleaned.split(/\s+/).length < 2) return;
    const req: ExtractedRequirement = {
      ref: formatRef(opts.startIndex + out.length),
      title: titleFrom(cleaned),
      description: cleaned,
      priority: detectPriority(body),
      acceptanceCriteria: [],
      source: opts.source,
      provenance: page !== undefined ? `page ${page}, line ${lineNo}` : `line ${lineNo}`,
      line: lineNo,
      kind,
    };
    if (page !== undefined) req.page = page;
    if (section) req.section = section;
    out.push(req);
    last = req;
    lastIndent = indent;
  };

  lines.forEach((raw, i) => {
    const lineNo = i + 1;
    const line = raw.replace(/\t/g, '  ');
    if (!line.trim()) {
      flushGwt();
      acMode = null;
      return;
    }
    const indent = line.length - line.trimStart().length;

    const ac = AC_HEADER_RE.exec(line);
    if (ac) {
      flushGwt();
      const rest = cleanItem(ac[1] ?? '');
      if (last && rest) last.acceptanceCriteria.push(...rest.split(/\s*;\s*/).filter(Boolean));
      acMode = { indent };
      return;
    }
    const g = GWT_RE.exec(line);
    const gWord = (g?.[1] ?? '').toLowerCase();
    // "Given" starts a criterion; When/Then/And/But only continue one already started.
    if (g && last && (gWord === 'given' || gwt !== null)) {
      const body = `${capitalize(gWord)} ${(g[2] ?? '').trim()}`.trim();
      if (gWord === 'given') {
        flushGwt();
        gwt = body;
      } else {
        gwt = `${gwt}; ${body}`;
      }
      return;
    }
    flushGwt();

    const heading = isHeadingLine(line);
    if (heading !== null) {
      section = heading;
      acMode = null;
      last = null;
      return;
    }

    const b = BULLET_RE.exec(line);
    if (b) {
      const body = b[3] ?? '';
      if (acMode && last && indent >= acMode.indent) {
        last.acceptanceCriteria.push(cleanItem(body));
        return;
      }
      acMode = null;
      if (last && indent > lastIndent && lastIndent >= 0 && !KEYWORD_RE.test(body)) {
        // sub-bullet without its own requirement keyword: detail of the parent item
        last.description = `${last.description}\n- ${cleanItem(body)}`;
        return;
      }
      push(body, lineNo, /^[-*•+▪◦‣]$/.test(b[2] ?? '') ? 'bullet' : 'numbered', indent);
      return;
    }
    acMode = null;
    for (const sentence of splitSentences(line.trim())) {
      if (KEYWORD_RE.test(sentence)) push(sentence, lineNo, 'sentence', -1);
    }
  });
  flushGwt();
}

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

// ------------------------------------------------------------------ review

export type ReviewFindingKind = 'missing_acceptance' | 'duplicate' | 'no_planned_work' | 'task_without_requirement' | 'vague';

export interface ReviewFinding {
  kind: ReviewFindingKind;
  requirementId?: UUID;
  taskId?: UUID;
  relatedId?: UUID;
  message: string;
  nextAction: string;
}

const STOPWORDS = new Set(
  'a an the to of and or for in on with be is are as by at it this that from must shall should will can could would need needs to user users system app able'.split(' '),
);

export function requirementTokens(text: string): Set<string> {
  const out = new Set<string>();
  for (const raw of text.toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/)) {
    if (!raw || STOPWORDS.has(raw)) continue;
    out.add(raw.length > 3 && raw.endsWith('s') && !raw.endsWith('ss') ? raw.slice(0, -1) : raw);
  }
  return out;
}

export function jaccard(a: Set<string>, b: Set<string>): number {
  if (!a.size && !b.size) return 1;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  return inter / (a.size + b.size - inter);
}

const VAGUE_TERMS = [
  'fast', 'quick', 'quickly', 'user-friendly', 'user friendly', 'easy', 'easily', 'intuitive', 'simple', 'etc',
  'efficient', 'robust', 'flexible', 'scalable', 'seamless', 'seamlessly', 'appropriate', 'as needed', 'and/or',
  'tbd', 'minimal', 'optimal', 'adequate', 'modern', 'nice', 'responsive', 'reliable', 'secure', 'better',
  'improved', 'some', 'several', 'various', 'as soon as possible', 'asap', 'state of the art',
];

export function vagueTerms(text: string): string[] {
  const t = ` ${text.toLowerCase().replace(/\s+/g, ' ')} `;
  if (/\d/.test(t)) return [];
  return VAGUE_TERMS.filter((w) => new RegExp(`(^|[^\\p{L}])${w.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}([^\\p{L}]|$)`, 'u').test(t));
}

/** Review findings for a project's requirements (deleted/rejected requirements are ignored). */
export function reviewRequirements(
  reqs: Requirement[],
  links: TraceLink[],
  tasks: Task[],
  opts: { traceabilityExpected: boolean },
): ReviewFinding[] {
  const live = reqs.filter((r) => !r.deletedAt && r.reviewStatus !== 'rejected');
  const liveTasks = tasks.filter((t) => !t.deletedAt && !t.archivedAt && t.status !== 'cancelled');
  const taskIds = new Set(liveTasks.map((t) => t.id));
  const liveLinks = links.filter((l) => !l.deletedAt);
  const out: ReviewFinding[] = [];

  for (const r of live) {
    if (!r.acceptanceCriteria.some((c) => c.trim())) {
      out.push({
        kind: 'missing_acceptance',
        requirementId: r.id,
        message: `${r.ref} has no acceptance criteria.`,
        nextAction: 'Add how you will know it is done.',
      });
    }
    const vague = vagueTerms(`${r.title} ${r.description}`);
    if (vague.length) {
      out.push({
        kind: 'vague',
        requirementId: r.id,
        message: `${r.ref} uses vague wording: ${vague.map((w) => `"${w}"`).join(', ')}.`,
        nextAction: 'Replace it with a measurable target (a number, limit or example).',
      });
    }
    if (r.priority !== 'wont') {
      const planned = liveLinks.some(
        (l) => l.requirementId === r.id && ((l.targetType === 'task' && !!l.targetId && taskIds.has(l.targetId)) || (l.targetType === 'wbs_node' && !!l.targetId)),
      );
      if (!planned) {
        out.push({
          kind: 'no_planned_work',
          requirementId: r.id,
          message: `${r.ref} has no planned work.`,
          nextAction: 'Link a task or work package, or generate a WBS draft.',
        });
      }
    }
  }

  const toks = live.map((r) => requirementTokens(`${r.title} ${r.description}`));
  for (let i = 0; i < live.length; i++) {
    for (let j = i + 1; j < live.length; j++) {
      const a = live[i] as Requirement;
      const b = live[j] as Requirement;
      if (jaccard(toks[i] as Set<string>, toks[j] as Set<string>) >= 0.8) {
        out.push({
          kind: 'duplicate',
          requirementId: b.id,
          relatedId: a.id,
          message: `${b.ref} looks like a duplicate of ${a.ref}.`,
          nextAction: `Merge ${b.ref} into ${a.ref}, or reword one of them.`,
        });
      }
    }
  }

  if (opts.traceabilityExpected) {
    const linked = new Set(liveLinks.filter((l) => l.targetType === 'task' && l.targetId).map((l) => l.targetId as UUID));
    const byId = new Map(liveTasks.map((t) => [t.id, t]));
    for (const t of liveTasks) {
      if (linked.has(t.id)) continue;
      let parentLinked = false;
      for (let p = t.parentTaskId; p; p = byId.get(p)?.parentTaskId) {
        if (linked.has(p)) {
          parentLinked = true;
          break;
        }
      }
      if (parentLinked || t.workType === 'unplanned') continue;
      out.push({
        kind: 'task_without_requirement',
        taskId: t.id,
        message: `"${t.title}" isn't linked to a requirement.`,
        nextAction: 'Link it to a requirement, or mark it as unplanned work.',
      });
    }
  }
  return out;
}

export interface ReviewSummary {
  headline: string;
  lines: string[];
  counts: Record<ReviewFindingKind, number>;
}

/**
 * Brand-voice summary, e.g. "Review 2 requirements with missing details." Returns the
 * headline string; use {@link summarizeReviewDetail} for per-kind lines.
 */
export function summarizeReview(findings: ReviewFinding[]): string {
  return summarizeReviewDetail(findings).headline;
}

export function summarizeReviewDetail(findings: ReviewFinding[]): ReviewSummary {
  const counts: Record<ReviewFindingKind, number> = {
    missing_acceptance: 0, duplicate: 0, no_planned_work: 0, task_without_requirement: 0, vague: 0,
  };
  for (const f of findings) counts[f.kind]++;
  const reqsWithGaps = new Set(
    findings.filter((f) => f.kind === 'missing_acceptance' || f.kind === 'vague' || f.kind === 'no_planned_work').map((f) => f.requirementId),
  ).size;
  const parts: string[] = [];
  if (reqsWithGaps) parts.push(`Review ${reqsWithGaps} ${reqsWithGaps === 1 ? 'requirement' : 'requirements'} with missing details.`);
  if (counts.duplicate) parts.push(`Check ${counts.duplicate} possible ${counts.duplicate === 1 ? 'duplicate' : 'duplicates'}.`);
  if (counts.task_without_requirement) {
    const n = counts.task_without_requirement;
    parts.push(`Link ${n} ${n === 1 ? 'task' : 'tasks'} to a requirement.`);
  }
  const lines: string[] = [];
  const say = (n: number, one: string, many: string) => n && lines.push(`${n} ${n === 1 ? one : many}`);
  say(counts.missing_acceptance, 'without acceptance criteria', 'without acceptance criteria');
  say(counts.vague, 'with vague wording', 'with vague wording');
  say(counts.no_planned_work, 'with no planned work', 'with no planned work');
  say(counts.duplicate, 'possible duplicate', 'possible duplicates');
  say(counts.task_without_requirement, 'task without a requirement', 'tasks without a requirement');
  return { headline: parts.length ? parts.join(' ') : 'Requirements look ready. Keep work moving.', lines, counts };
}

// ------------------------------------------------------------------ traceability

export interface TraceRef {
  id: UUID;
  title: string;
}

export interface TraceabilityRow {
  requirementId: UUID;
  ref: string;
  title: string;
  priority: ReqPriority;
  deliverable: TraceRef | null;
  workPackage: TraceRef | null;
  task: (TraceRef & { status: Task['status'] }) | null;
  evidence: { linkId: UUID; text: string; verified: boolean }[];
  status: 'verified' | 'traced' | 'partial' | 'untraced';
}

/**
 * One row per (requirement, task) pair, walking WBS ancestry for the deliverable/phase and
 * work package. Tasks come from direct task links and from tasks under linked nodes.
 * Requirements linked only to empty nodes get a node-only row; unlinked ones an empty row.
 */
export function traceabilityRows(reqs: Requirement[], links: TraceLink[], nodes: WbsNode[], tasks: Task[]): TraceabilityRow[] {
  const nodeById = new Map(nodes.filter((n) => !n.deletedAt).map((n) => [n.id, n]));
  const liveTasks = tasks.filter((t) => !t.deletedAt);
  const taskById = new Map(liveTasks.map((t) => [t.id, t]));
  const liveLinks = links.filter((l) => !l.deletedAt);
  const rows: TraceabilityRow[] = [];

  const ancestry = (nodeId: UUID | null | undefined) => {
    let deliverable: TraceRef | null = null;
    let workPackage: TraceRef | null = null;
    const seen = new Set<UUID>();
    for (let id = nodeId; id && !seen.has(id); id = nodeById.get(id)?.parentId) {
      seen.add(id);
      const n = nodeById.get(id);
      if (!n) break;
      if (n.kind === 'work_package' && !workPackage) workPackage = { id: n.id, title: n.title };
      if ((n.kind === 'deliverable' || n.kind === 'phase') && !deliverable) deliverable = { id: n.id, title: n.title };
    }
    return { deliverable, workPackage };
  };
  const taskNode = (t: Task): UUID | null => {
    const seen = new Set<UUID>();
    for (let cur: Task | undefined = t; cur && !seen.has(cur.id); cur = cur.parentTaskId ? taskById.get(cur.parentTaskId) : undefined) {
      seen.add(cur.id);
      if (cur.wbsNodeId) return cur.wbsNodeId;
    }
    return null;
  };
  const descendants = (rootId: UUID): Set<UUID> => {
    const out = new Set<UUID>([rootId]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const n of nodeById.values()) if (n.parentId && out.has(n.parentId) && !out.has(n.id)) {
        out.add(n.id);
        grew = true;
      }
    }
    return out;
  };

  const sorted = reqs.filter((r) => !r.deletedAt).slice().sort((a, b) => a.ref.localeCompare(b.ref, undefined, { numeric: true }));
  for (const r of sorted) {
    const mine = liveLinks.filter((l) => l.requirementId === r.id);
    const evidence = mine
      .filter((l) => l.targetType === 'evidence')
      .map((l) => ({ linkId: l.id, text: l.evidence ?? '', verified: l.verified }));
    const verified = evidence.some((e) => e.verified);
    const taskIds: UUID[] = [];
    const add = (id: UUID) => !taskIds.includes(id) && taskIds.push(id);
    for (const l of mine) if (l.targetType === 'task' && l.targetId && taskById.has(l.targetId)) add(l.targetId);
    const nodeLinks = mine.filter((l) => l.targetType === 'wbs_node' && l.targetId && nodeById.has(l.targetId));
    const emptyNodes: UUID[] = [];
    for (const l of nodeLinks) {
      const under = descendants(l.targetId as UUID);
      const found = liveTasks.filter((t) => !t.parentTaskId && under.has(taskNode(t) ?? ''));
      found.forEach((t) => add(t.id));
      if (!found.length) emptyNodes.push(l.targetId as UUID);
    }
    const base = { requirementId: r.id, ref: r.ref, title: r.title, priority: r.priority, evidence };
    for (const id of taskIds) {
      const t = taskById.get(id) as Task;
      rows.push({ ...base, ...ancestry(taskNode(t)), task: { id: t.id, title: t.title, status: t.status }, status: verified ? 'verified' : 'traced' });
    }
    for (const nid of emptyNodes) {
      rows.push({ ...base, ...ancestry(nid), task: null, status: verified ? 'verified' : 'partial' });
    }
    if (!taskIds.length && !emptyNodes.length) {
      rows.push({ ...base, deliverable: null, workPackage: null, task: null, status: verified ? 'verified' : 'untraced' });
    }
  }
  return rows;
}
