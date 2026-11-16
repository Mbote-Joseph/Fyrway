/**
 * Test/demo factories for planning records. Pure (no test-framework imports) so specs
 * and demo seeders can share them. Defaults: workspace "ws-1", project "p-1".
 */
import type {
  ActivityEvent,
  Dependency,
  Issue,
  Project,
  Requirement,
  Risk,
  Task,
  TimeEntry,
  TraceLink,
  WbsNode,
  WorkspaceSettings,
} from '../model/types';
import { buildTask } from './task-rules';

const T0 = '2026-11-01T00:00:00.000Z';
let seq = 0;
const nextId = (p: string) => `${p}-${++seq}`;

export function makeTask(over: Partial<Task> = {}): Task {
  const id = over.id ?? nextId('t');
  return buildTask({ projectId: 'p-1', workspaceId: 'ws-1', title: `Task ${id}`, ...over }, { id, now: over.createdAt ?? T0 });
}

export function makeDep(predecessorId: string, successorId: string, over: Partial<Dependency> = {}): Dependency {
  return {
    id: over.id ?? nextId('d'),
    workspaceId: 'ws-1',
    projectId: 'p-1',
    createdAt: T0,
    updatedAt: T0,
    version: 0,
    predecessorId,
    successorId,
    type: 'FS',
    lagDays: 0,
    ...over,
  };
}

export function makeNode(over: Partial<WbsNode> = {}): WbsNode {
  return {
    id: over.id ?? nextId('n'),
    workspaceId: 'ws-1',
    projectId: 'p-1',
    createdAt: T0,
    updatedAt: T0,
    version: 0,
    parentId: null,
    kind: 'phase',
    title: 'Node',
    order: 0,
    milestone: false,
    approved: false,
    locked: false,
    origin: 'manual',
    ...over,
  };
}

export function makeProject(over: Partial<Project> = {}): Project {
  return {
    id: 'p-1',
    workspaceId: 'ws-1',
    createdAt: T0,
    updatedAt: T0,
    version: 0,
    name: 'Project',
    type: 'freelance',
    status: 'active',
    billingEnabled: false,
    currency: 'USD',
    color: '#E8590C',
    objective: '',
    scope: '',
    reviewCriteria: '',
    owners: [],
    contacts: [],
    wipLimit: 0,
    tags: [],
    customFields: [],
    ...over,
  };
}

export function makeRequirement(over: Partial<Requirement> = {}): Requirement {
  return {
    id: over.id ?? nextId('r'),
    workspaceId: 'ws-1',
    projectId: 'p-1',
    createdAt: T0,
    updatedAt: T0,
    version: 0,
    ref: 'REQ-001',
    title: 'Requirement',
    description: '',
    source: 'brief',
    priority: 'must',
    acceptanceCriteria: [],
    reviewStatus: 'draft',
    origin: 'manual',
    ...over,
  };
}

export function makeLink(requirementId: string, targetType: TraceLink['targetType'], targetId: string | null, over: Partial<TraceLink> = {}): TraceLink {
  return {
    id: over.id ?? nextId('l'),
    workspaceId: 'ws-1',
    projectId: 'p-1',
    createdAt: T0,
    updatedAt: T0,
    version: 0,
    requirementId,
    targetType,
    targetId,
    verified: false,
    ...over,
  };
}

export function makeEvent(entityId: string, type: ActivityEvent['type'], at: string, over: Partial<ActivityEvent> = {}): ActivityEvent {
  return {
    id: over.id ?? nextId('e'),
    workspaceId: 'ws-1',
    createdAt: at,
    updatedAt: at,
    version: 0,
    entityType: 'task',
    entityId,
    projectId: 'p-1',
    type,
    at,
    actor: 'me',
    ...over,
  };
}

export function makeTimeEntry(over: Partial<TimeEntry> = {}): TimeEntry {
  return {
    id: over.id ?? nextId('te'),
    workspaceId: 'ws-1',
    projectId: 'p-1',
    createdAt: T0,
    updatedAt: T0,
    version: 0,
    taskId: null,
    startedAt: '2026-11-16T09:00:00.000Z',
    endedAt: '2026-11-16T10:00:00.000Z',
    minutes: 60,
    billable: false,
    source: 'manual',
    ...over,
  };
}

export function makeRisk(over: Partial<Risk> = {}): Risk {
  return {
    id: over.id ?? nextId('risk'),
    workspaceId: 'ws-1',
    projectId: 'p-1',
    createdAt: T0,
    updatedAt: T0,
    version: 0,
    title: 'Risk',
    probability: 3,
    impact: 3,
    owner: 'me',
    mitigation: '',
    status: 'open',
    ...over,
  };
}

export function makeIssue(over: Partial<Issue> = {}): Issue {
  return {
    id: over.id ?? nextId('iss'),
    workspaceId: 'ws-1',
    projectId: 'p-1',
    createdAt: T0,
    updatedAt: T0,
    version: 0,
    title: 'Issue',
    description: '',
    owner: 'me',
    status: 'open',
    ...over,
  };
}

export function makeSettings(over: Partial<WorkspaceSettings> = {}): WorkspaceSettings {
  return {
    workingDays: [1, 2, 3, 4, 5],
    holidays: [],
    weeklyCapacityHours: 40,
    wipLimit: 0,
    statusWipLimits: {},
    agingThresholdDays: 7,
    timezone: 'UTC',
    privacyMode: false,
    traceabilityExpected: false,
    ...over,
  };
}
