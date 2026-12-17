import { Routes } from '@angular/router';

export const INVOICE_ROUTES: Routes = [
  { path: '', title: 'Invoices · Fyrway', loadComponent: () => import('./invoice-list.page').then((m) => m.InvoiceListPage) },
  { path: 'quotes', title: 'Quotes · Fyrway', loadComponent: () => import('./quote-list.page').then((m) => m.QuoteListPage) },
  { path: 'quotes/:id', title: 'Quote · Fyrway', loadComponent: () => import('./quote-editor.page').then((m) => m.QuoteEditorPage) },
  { path: 'expenses', title: 'Expenses · Fyrway', loadComponent: () => import('./expense-list.page').then((m) => m.ExpenseListPage) },
  { path: 'not-invoiced', title: 'Not invoiced · Fyrway', loadComponent: () => import('./uninvoiced.page').then((m) => m.UninvoicedPage) },
  { path: 'new', title: 'New invoice · Fyrway', loadComponent: () => import('./invoice-new.page').then((m) => m.InvoiceNewPage) },
  { path: ':id', title: 'Invoice · Fyrway', loadComponent: () => import('./invoice-editor.page').then((m) => m.InvoiceEditorPage) },
];
