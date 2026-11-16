import { Routes } from '@angular/router';
import { ChangeDetectionStrategy, Component } from '@angular/core';

/** PLACEHOLDER — replaced by the owning feature team. */
@Component({ selector: 'fy-reports-placeholder', changeDetection: ChangeDetectionStrategy.OnPush, template: `<div class="page"><h1>reports</h1><p class="muted">Not built yet.</p></div>` })
class Placeholder {}

export const REPORT_ROUTES: Routes = [{ path: '**', component: Placeholder }];
