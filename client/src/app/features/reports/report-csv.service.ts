import { Injectable, inject } from '@angular/core';
import { PLATFORM } from '../../core/platform/platform';
import { toCsv, type CsvCell } from '../../core/domain/csv';
import { ToastService } from '../../shared/ui/toast.service';

/** CSV export for report tables (download on web, save dialog / share sheet natively). */
@Injectable({ providedIn: 'root' })
export class ReportCsvService {
  private readonly platform = inject(PLATFORM);
  private readonly toast = inject(ToastService);

  async save(name: string, headers: string[], rows: CsvCell[][]): Promise<void> {
    try {
      await this.platform.files.save(name, 'text/csv', toCsv(headers, rows, { bom: true }));
      this.toast.success(`Exported ${name}.`);
    } catch (e) {
      this.toast.error(`Could not export ${name}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
}
