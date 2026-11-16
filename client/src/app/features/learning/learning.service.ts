import { Injectable, inject } from '@angular/core';
import { StoreService } from '../../core/data/store.service';
import { projectDefaults } from '../../core/data/defaults';
import { newId } from '../../core/data/ids';
import { statusAfterActivity, withLevel } from '../../core/domain/learning';
import { normalizeLinkInput } from '../../core/domain/rich-text';
import type { ChecklistItem, LearningObjective, LearningResource, ObjectiveStatus, Project, Skill, SkillLevel, Task } from '../../core/model/types';
import { localToday } from '../../shared/util/format';
import { createLearningTask } from './learning-util';

export const LEARNING_PROJECT_NAME = 'Learning & growth';

export interface NewSkill {
  name: string;
  category?: string;
  description?: string;
  level: SkillLevel;
  targetLevel: SkillLevel;
  targetDate?: string | null;
}

export interface NewObjective {
  title: string;
  outcome?: string;
  skillIds?: string[];
  projectId?: string | null;
  targetDate?: string | null;
  criteria?: string[];
}

/** Actions on skills and learning objectives (all local-first store writes). */
@Injectable({ providedIn: 'root' })
export class LearningService {
  private readonly store = inject(StoreService);

  readonly skills = this.store.list('skill');
  readonly objectives = this.store.list('learning_objective');

  addSkill(v: NewSkill): Skill {
    const name = v.name.trim();
    if (!name) throw new Error('Give the skill a name.');
    return this.store.create('skill', {
      name,
      category: v.category?.trim() ?? '',
      description: v.description?.trim() ?? '',
      level: v.level,
      targetLevel: v.targetLevel,
      targetDate: v.targetDate || null,
      status: v.targetLevel > 0 && v.level >= v.targetLevel ? 'achieved' : 'active',
      log: [],
    });
  }

  updateSkill(id: string, patch: Partial<Skill>): Skill {
    const cur = this.store.get('skill', id);
    if (!cur) throw new Error('Skill not found.');
    const next = { ...cur, ...patch };
    // Changing the target can reach or leave it.
    if (patch.targetLevel !== undefined && cur.status !== 'paused') {
      next.status = next.targetLevel > 0 && next.level >= next.targetLevel ? 'achieved' : 'active';
    }
    return this.store.update('skill', id, { ...patch, status: next.status });
  }

  setLevel(id: string, level: number): Skill {
    const cur = this.store.get('skill', id);
    if (!cur) throw new Error('Skill not found.');
    if (level === cur.level) return cur;
    return this.store.update('skill', id, withLevel(cur, level, localToday(), newId()));
  }

  /** Log a practice session; also starts the linked objective if it hadn't started. */
  logPractice(skillId: string, v: { date: string; minutes: number; note: string; objectiveId?: string | null }): Skill {
    const cur = this.store.get('skill', skillId);
    if (!cur) throw new Error('Skill not found.');
    const minutes = Math.round(v.minutes);
    if (!(minutes > 0 && minutes <= 1440)) throw new Error('Enter between 1 and 1440 minutes.');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(v.date)) throw new Error('Choose a date.');
    if (v.date > localToday()) throw new Error('Practice can’t be logged in the future.');
    let result!: Skill;
    this.store.transaction(() => {
      result = this.store.update('skill', skillId, {
        log: [...cur.log, { id: newId(), date: v.date, minutes, note: v.note.trim(), objectiveId: v.objectiveId || null }],
      });
      const obj = v.objectiveId ? this.store.get('learning_objective', v.objectiveId) : null;
      if (obj && obj.status === 'not_started') this.store.update('learning_objective', obj.id, { status: 'in_progress' });
    });
    return result;
  }

  removePractice(skillId: string, entryId: string): Skill {
    const cur = this.store.get('skill', skillId);
    if (!cur) throw new Error('Skill not found.');
    return this.store.update('skill', skillId, { log: cur.log.filter((e) => e.id !== entryId) });
  }

  removeSkill(id: string) {
    this.store.transaction(() => {
      this.store.remove('skill', id);
      for (const o of this.store.snapshot('learning_objective')) {
        if (o.skillIds.includes(id)) this.store.update('learning_objective', o.id, { skillIds: o.skillIds.filter((s) => s !== id) });
      }
    });
  }

  addObjective(v: NewObjective): LearningObjective {
    const title = v.title.trim();
    if (!title) throw new Error('Describe what you will be able to do.');
    return this.store.create('learning_objective', {
      title,
      outcome: v.outcome?.trim() ?? '',
      status: 'not_started',
      skillIds: v.skillIds ?? [],
      projectId: v.projectId || null,
      targetDate: v.targetDate || null,
      criteria: (v.criteria ?? []).map((t) => t.trim()).filter(Boolean).map((text) => ({ id: newId(), text, done: false })),
      resources: [],
      reflection: '',
      achievedAt: null,
      taskIds: [],
    });
  }

  updateObjective(id: string, patch: Partial<LearningObjective>): LearningObjective {
    return this.store.update('learning_objective', id, patch);
  }

  setStatus(id: string, status: ObjectiveStatus): LearningObjective {
    const cur = this.store.get('learning_objective', id);
    if (!cur) throw new Error('Objective not found.');
    return this.store.update('learning_objective', id, {
      status,
      achievedAt: status === 'achieved' ? (cur.achievedAt ?? new Date().toISOString()) : null,
    });
  }

  setCriteria(id: string, criteria: ChecklistItem[]): LearningObjective {
    const cur = this.store.get('learning_objective', id);
    if (!cur) throw new Error('Objective not found.');
    const progressed = criteria.some((c) => c.done && !cur.criteria.find((x) => x.id === c.id)?.done);
    return this.store.update('learning_objective', id, { criteria, ...(progressed ? { status: statusAfterActivity(cur) } : {}) });
  }

  addResource(id: string, title: string, url: string): LearningObjective {
    const cur = this.store.get('learning_objective', id);
    if (!cur) throw new Error('Objective not found.');
    const t = title.trim();
    let href: string | null = null;
    if (url.trim()) {
      href = normalizeLinkInput(url);
      if (!href || !/^https?:/i.test(href)) throw new Error('Use a web address (https://…).');
    }
    if (!t && !href) throw new Error('Give the resource a title or a link.');
    const res: LearningResource = { id: newId(), title: t || href!, url: href, done: false };
    return this.store.update('learning_objective', id, { resources: [...cur.resources, res] });
  }

  toggleResource(id: string, resId: string): LearningObjective {
    const cur = this.store.get('learning_objective', id)!;
    const resources = cur.resources.map((r) => (r.id === resId ? { ...r, done: !r.done } : r));
    const started = resources.find((r) => r.id === resId)?.done;
    return this.store.update('learning_objective', id, { resources, ...(started ? { status: statusAfterActivity(cur) } : {}) });
  }

  removeResource(id: string, resId: string): LearningObjective {
    const cur = this.store.get('learning_objective', id)!;
    return this.store.update('learning_objective', id, { resources: cur.resources.filter((r) => r.id !== resId) });
  }

  removeObjective(id: string) {
    this.store.remove('learning_objective', id);
  }

  /** The personal "Learning & growth" project used for practice tasks without a project (created on first use). */
  learningProject(): Project {
    const existing = this.store
      .snapshot('project')
      .find((p) => !p.deletedAt && p.name === LEARNING_PROJECT_NAME && p.type === 'personal' && p.status !== 'archived');
    if (existing) return existing;
    return this.store.create('project', {
      ...projectDefaults('personal'),
      name: LEARNING_PROJECT_NAME,
      objective: 'Practice tasks from learning objectives.',
      status: 'active',
    });
  }

  /** Create a practice task for an objective (in its project, else "Learning & growth"), due on its target date. */
  createPracticeTask(objectiveId: string, title: string, projectId?: string | null): Task {
    const o = this.store.get('learning_objective', objectiveId);
    if (!o) throw new Error('Objective not found.');
    const t = title.trim() || `Practise: ${o.title}`;
    let task!: Task;
    this.store.transaction(() => {
      const pid = projectId || o.projectId || this.learningProject().id;
      task = createLearningTask(this.store, pid, t, `Practice for the learning objective “${o.title}”.`, 'learning');
      if (o.targetDate && o.targetDate >= localToday()) task = this.store.update('task', task.id, { dueDate: o.targetDate });
      this.store.update('learning_objective', o.id, { taskIds: [...o.taskIds, task.id], status: statusAfterActivity(o) });
    });
    return task;
  }
}
