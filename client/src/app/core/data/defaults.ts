import type { Client, CurrencyCode, Project, ProjectType, Task, Workspace, WorkspaceSettings } from '../model/types';

export function defaultSettings(): WorkspaceSettings {
  let tz = 'UTC';
  try {
    tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    /* keep UTC */
  }
  return {
    workingDays: [1, 2, 3, 4, 5],
    holidays: [],
    weeklyCapacityHours: 40,
    wipLimit: 5,
    statusWipLimits: { in_progress: 3, in_review: 3 },
    agingThresholdDays: 7,
    timezone: tz,
    privacyMode: false,
    traceabilityExpected: true,
  };
}

export function defaultWorkspace(id: string, now: string): Workspace {
  return {
    id,
    workspaceId: id,
    createdAt: now,
    updatedAt: now,
    version: 0,
    deletedAt: null,
    name: 'My work',
    mode: 'local',
    localInvoiceSeq: 0,
    settings: defaultSettings(),
    issuer: {
      businessName: '',
      invoicePrefix: 'FYR',
      defaultCurrency: 'USD',
      defaultTaxRate: '0',
      defaultTaxLabel: 'Tax',
      defaultPaymentTermsDays: 14,
    },
  };
}

export const PROJECT_TYPE_LABELS: Record<ProjectType, string> = {
  freelance: 'Freelance',
  thesis: 'Thesis',
  senior: 'Senior project',
  side: 'Side project',
  personal: 'Personal',
};

export const PROJECT_COLORS = ['#FF755F', '#FFC475', '#9F342E', '#3D507E', '#236450', '#5D5261', '#79501C', '#322337'];

/** Defaults for a new task; callers override what they know. Pass the task's client (see `defaultTaskClientId`). */
export function taskDefaults(
  projectId: string,
  clientId: string | null = null,
): Omit<Task, 'id' | 'workspaceId' | 'createdAt' | 'updatedAt' | 'version'> {
  return {
    projectId,
    clientId,
    title: '',
    description: '',
    status: 'backlog',
    priority: 'medium',
    workType: 'planned',
    constraint: 'asap',
    commitment: 'tentative',
    milestone: false,
    blocked: false,
    checklist: [],
    acceptance: [],
    tags: [],
    progress: 0,
    order: Date.now(),
    billable: true,
    customFields: [],
    origin: 'manual',
  };
}

/** Defaults for a new project. Personal projects never enable billing. */
export function projectDefaults(type: ProjectType): Omit<Project, 'id' | 'workspaceId' | 'createdAt' | 'updatedAt' | 'version'> {
  return {
    name: '',
    type,
    status: 'active',
    clientId: null,
    billingEnabled: type === 'freelance',
    currency: 'USD',
    hourlyRate: null,
    color: PROJECT_COLORS[0],
    objective: '',
    scope: '',
    reviewCriteria: '',
    owners: ['me'],
    contacts: [],
    wipLimit: 0,
    tags: [],
    customFields: [],
  };
}

// ---------------------------------------------------------------- clients

/** Project types whose work is your own by default (tasks default to the "Me" client). */
export const SELF_PROJECT_TYPES: readonly ProjectType[] = ['personal', 'thesis', 'senior', 'side'];

export const SELF_CLIENT_NAME = 'Me (personal)';

export const CLIENT_KIND_LABELS: Record<NonNullable<Client['kind']>, string> = {
  individual: 'Individual',
  group: 'Group',
  self: 'Me',
};

/** Fixed RFC 4122 namespace for self-client ids (mirrored by the server: `billing.self_client.SELF_CLIENT_NAMESPACE`). */
export const SELF_CLIENT_NAMESPACE = '5f1c0a3e-7b2d-4c8e-9a41-2d6f0e9b7c15';

/**
 * Deterministic id of a workspace's built-in "Me (personal)" client: UUID v5
 * (SHA-1) of the lowercase workspace id in `SELF_CLIENT_NAMESPACE`. Two devices
 * of the same synced workspace therefore always agree on the same record, and the
 * server can recognise it (`uuid.uuid5(namespace, workspace_id)`).
 */
export function selfClientId(workspaceId: string): string {
  const ns = hexToBytes(SELF_CLIENT_NAMESPACE.replace(/-/g, ''));
  const name = new TextEncoder().encode(workspaceId.toLowerCase());
  const input = new Uint8Array(ns.length + name.length);
  input.set(ns, 0);
  input.set(name, ns.length);
  const h = sha1(input).slice(0, 16);
  h[6] = (h[6] & 0x0f) | 0x50; // version 5
  h[8] = (h[8] & 0x3f) | 0x80; // RFC 4122 variant
  const hex = [...h].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function isSelfClient(c: Pick<Client, 'kind'> | null | undefined): boolean {
  return c?.kind === 'self';
}

export function clientKind(c: Pick<Client, 'kind'> | null | undefined): NonNullable<Client['kind']> {
  return c?.kind ?? 'individual';
}

/** The built-in "Me (personal)" client record for a workspace. */
export function selfClientRecord(workspaceId: string, now: string, currency: CurrencyCode = 'USD'): Client {
  return {
    id: selfClientId(workspaceId),
    workspaceId,
    createdAt: now,
    updatedAt: now,
    version: 0,
    deletedAt: null,
    name: SELF_CLIENT_NAME,
    kind: 'self',
    defaultCurrency: currency,
    hourlyRate: null,
    members: [],
    notes: 'Your own work: thesis, personal and side work nobody pays for. Never billed.',
    archivedAt: null,
  };
}

/**
 * Default client for a new task in a project: the project's default client, else
 * the self client for own-work project types (personal, thesis, senior, side),
 * else null (the user must pick one).
 */
export function defaultTaskClientId(
  project: Pick<Project, 'type' | 'clientId' | 'workspaceId'> | null | undefined,
  workspaceId?: string,
): string | null {
  if (!project) return null;
  if (project.clientId) return project.clientId;
  if (SELF_PROJECT_TYPES.includes(project.type)) return selfClientId(workspaceId ?? project.workspaceId);
  return null;
}

/** Fallback when no user choice is possible (migration, generators): project default, else self. */
export function fallbackTaskClientId(project: Pick<Project, 'clientId'> | null | undefined, workspaceId: string): string {
  return project?.clientId || selfClientId(workspaceId);
}

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

/** Minimal synchronous SHA-1 (only used for deterministic ids, not for security). */
function sha1(msg: Uint8Array): Uint8Array {
  const ml = msg.length;
  const withOne = ml + 1;
  const total = Math.ceil((withOne + 8) / 64) * 64;
  const buf = new Uint8Array(total);
  buf.set(msg);
  buf[ml] = 0x80;
  const view = new DataView(buf.buffer);
  const bits = ml * 8;
  view.setUint32(total - 8, Math.floor(bits / 0x100000000));
  view.setUint32(total - 4, bits >>> 0);
  let h0 = 0x67452301, h1 = 0xefcdab89, h2 = 0x98badcfe, h3 = 0x10325476, h4 = 0xc3d2e1f0;
  const w = new Uint32Array(80);
  for (let off = 0; off < total; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(off + i * 4);
    for (let i = 16; i < 80; i++) {
      const x = w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16];
      w[i] = (x << 1) | (x >>> 31);
    }
    let a = h0, b = h1, c = h2, d = h3, e = h4;
    for (let i = 0; i < 80; i++) {
      let f: number, k: number;
      if (i < 20) { f = (b & c) | (~b & d); k = 0x5a827999; }
      else if (i < 40) { f = b ^ c ^ d; k = 0x6ed9eba1; }
      else if (i < 60) { f = (b & c) | (b & d) | (c & d); k = 0x8f1bbcdc; }
      else { f = b ^ c ^ d; k = 0xca62c1d6; }
      const t = (((a << 5) | (a >>> 27)) + f + e + k + w[i]) >>> 0;
      e = d; d = c; c = (b << 30) | (b >>> 2); b = a; a = t;
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0; h4 = (h4 + e) >>> 0;
  }
  const out = new Uint8Array(20);
  const ov = new DataView(out.buffer);
  [h0, h1, h2, h3, h4].forEach((h, i) => ov.setUint32(i * 4, h >>> 0));
  return out;
}
