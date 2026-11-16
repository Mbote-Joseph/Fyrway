import { Routes } from '@angular/router';

/** Planning area: projects list, wizard, templates and project detail with lazy tab routes. */
export const PROJECT_ROUTES: Routes = [
  { path: '', title: 'Projects · Fyrway', loadComponent: () => import('./projects-list.page').then((m) => m.ProjectsListPage) },
  { path: 'new', title: 'New project · Fyrway', loadComponent: () => import('./project-wizard.page').then((m) => m.ProjectWizardPage) },
  { path: 'templates', title: 'Project templates · Fyrway', loadComponent: () => import('./templates.page').then((m) => m.ProjectTemplatesPage) },
  {
    path: ':id',
    title: 'Project · Fyrway',
    loadComponent: () => import('./project-detail.page').then((m) => m.ProjectDetailPage),
    children: [
      { path: '', pathMatch: 'full', redirectTo: 'overview' },
      { path: 'overview', loadComponent: () => import('./tabs/overview.tab').then((m) => m.ProjectOverviewTab) },
      { path: 'requirements', loadComponent: () => import('./tabs/requirements/requirements.tab').then((m) => m.ProjectRequirementsTab) },
      { path: 'tasks', loadComponent: () => import('./tabs/embed.tabs').then((m) => m.ProjectTasksTab) },
      { path: 'wbs', loadComponent: () => import('./tabs/wbs.tab').then((m) => m.ProjectWbsTab) },
      { path: 'gantt', loadComponent: () => import('./tabs/gantt.tab').then((m) => m.ProjectGanttTab) },
      { path: 'calendar', loadComponent: () => import('./tabs/embed.tabs').then((m) => m.ProjectCalendarTab) },
      { path: 'notes', loadComponent: () => import('./tabs/embed.tabs').then((m) => m.ProjectNotesTab) },
      { path: 'risks', loadComponent: () => import('./tabs/risks.tab').then((m) => m.ProjectRisksTab) },
      { path: 'activity', loadComponent: () => import('./tabs/embed.tabs').then((m) => m.ProjectActivityTab) },
      { path: 'billing', loadComponent: () => import('./tabs/embed.tabs').then((m) => m.ProjectBillingTab) },
    ],
  },
];
