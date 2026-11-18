import { CLIENT_KIND_LABELS } from '../../core/data/defaults';
import { formatPhone, phoneSearchForms } from '../../core/domain/phone';
import type { Client } from '../../core/model/types';
import type { ComboOption } from './combobox.component';

/**
 * Client choices for a searchable picker: "Me (personal)" first, then by name.
 * Archived clients are left out unless currently chosen. You can type the name, phone
 * (any format), email, or a member's name or phone to find a client.
 */
export function clientComboOptions(clients: readonly Client[], opts: { currentId?: string | null; includeSelf?: boolean } = {}): ComboOption[] {
  return clients
    .filter((c) => (!c.archivedAt || c.id === opts.currentId) && (opts.includeSelf !== false || c.kind !== 'self'))
    .sort((a, b) => Number(b.kind === 'self') - Number(a.kind === 'self') || a.name.localeCompare(b.name))
    .map((c) => ({
      value: c.id,
      label: c.name,
      hint: [c.kind === 'self' ? 'Your own work' : CLIENT_KIND_LABELS[c.kind ?? 'individual'], c.phone ? formatPhone(c.phone) : '', c.archivedAt ? 'Archived' : '']
        .filter(Boolean)
        .join(' · '),
      keywords: [c.email ?? '', ...phoneSearchForms(c.phone), ...(c.members ?? []).flatMap((m) => [m.name, m.email ?? '', ...phoneSearchForms(m.phone)])].join(' '),
    }));
}
