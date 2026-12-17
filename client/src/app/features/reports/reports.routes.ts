import { Routes } from '@angular/router';

export const REPORT_ROUTES: Routes = [
  {
    path: '',
    loadComponent: () => import('./reports-shell.page').then((m) => m.ReportsShellPage),
    children: [
      { path: '', pathMatch: 'full', redirectTo: 'flow' },
      { path: 'flow', title: 'Flow · Reports · Fyrway', loadComponent: () => import('./flow-report.page').then((m) => m.FlowReportPage) },
      { path: 'workload', title: 'Workload · Reports · Fyrway', loadComponent: () => import('./workload-report.page').then((m) => m.WorkloadReportPage) },
      { path: 'estimates', title: 'Estimate vs actual · Reports · Fyrway', loadComponent: () => import('./estimate-report.page').then((m) => m.EstimateReportPage) },
      { path: 'income', title: 'Income · Reports · Fyrway', loadComponent: () => import('./income-report.page').then((m) => m.IncomeReportPage) },
      { path: 'tax', title: 'Tax · Reports · Fyrway', loadComponent: () => import('./tax-report.page').then((m) => m.TaxReportPage) },
      { path: 'timesheet', title: 'Timesheet · Reports · Fyrway', loadComponent: () => import('./timesheet-report.page').then((m) => m.TimesheetReportPage) },
      { path: 'billing', title: 'Billing · Reports · Fyrway', loadComponent: () => import('./billing-report.page').then((m) => m.BillingReportPage) },
    ],
  },
];
