import type { Project, ProjectType, Task, Workspace, WorkspaceSettings } from '../model/types';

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

/** Defaults for a new task; callers override what they know. */
export function taskDefaults(projectId: string): Omit<Task, 'id' | 'workspaceId' | 'createdAt' | 'updatedAt' | 'version'> {
  return {
    projectId,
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
