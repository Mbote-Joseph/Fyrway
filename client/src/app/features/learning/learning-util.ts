import type { StoreService } from '../../core/data/store.service';
import { taskDefaults, fallbackTaskClientId } from '../../core/data/defaults';
import type { Retrospective, Task } from '../../core/model/types';

export const RETRO_TEMPLATES: Record<Retrospective['template'], { label: string; sections: { key: string; label: string; hint: string }[] }> = {
  start_stop_continue: {
    label: 'Start, stop, continue',
    sections: [
      { key: 'start', label: 'Start', hint: 'Practices to try next time' },
      { key: 'stop', label: 'Stop', hint: 'What slowed the work down' },
      { key: 'continue', label: 'Continue', hint: 'What kept work moving' },
    ],
  },
  went_well_improve: {
    label: 'Went well, to improve',
    sections: [
      { key: 'went_well', label: 'Went well', hint: 'What helped the work flow' },
      { key: 'improve', label: 'To improve', hint: 'Where the process got in the way' },
    ],
  },
  four_ls: {
    label: '4Ls: liked, learned, lacked, longed for',
    sections: [
      { key: 'liked', label: 'Liked', hint: 'What worked in the process' },
      { key: 'learned', label: 'Learned', hint: 'New knowledge or skills' },
      { key: 'lacked', label: 'Lacked', hint: 'Missing information, tools or time' },
      { key: 'longed_for', label: 'Longed for', hint: 'What would have made it easier' },
    ],
  },
};

export const REPEAT_SECTION = { key: 'repeat', label: 'What should you repeat on the next project?', hint: 'Practices worth making a habit or a template' };

/**
 * Create a task from a learning artifact (retro action, experiment follow-up).
 * Client: the project's default client, else "Me (personal)" (improvement work is your own).
 */
export function createLearningTask(store: StoreService, projectId: string, title: string, description: string, origin: Task['origin'] = 'retro'): Task {
  return store.create('task', {
    ...taskDefaults(projectId, fallbackTaskClientId(store.get('project', projectId), store.activeWorkspaceId())),
    title,
    description,
    status: 'ready',
    workType: 'planned',
    origin,
  });
}
