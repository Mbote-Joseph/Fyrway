import type { StoreService } from '../../core/data/store.service';
import type { Attachment } from '../../core/model/types';

export interface FileOwner {
  label: string;
  link: string[];
  kind: string;
}

/** What a file belongs to, for the Files page. */
export function ownerOf(a: Pick<Attachment, 'ownerType' | 'ownerId'>, store: Pick<StoreService, 'get'>): FileOwner | null {
  switch (a.ownerType) {
    case 'task': {
      const t = store.get('task', a.ownerId);
      return t && !t.deletedAt ? { label: t.title, link: ['/tasks', t.id], kind: 'Task' } : null;
    }
    case 'project': {
      const p = store.get('project', a.ownerId);
      return p && !p.deletedAt ? { label: p.name, link: ['/projects', p.id], kind: 'Project' } : null;
    }
    case 'client': {
      const c = store.get('client', a.ownerId);
      return c && !c.deletedAt ? { label: c.name.replace(/^[~\s]+/, ''), link: ['/clients', c.id], kind: 'Client' } : null;
    }
    case 'note': {
      const n = store.get('note', a.ownerId);
      return n && !n.deletedAt ? { label: n.title || 'Note', link: ['/notes', n.id], kind: 'Note' } : null;
    }
    case 'invoice': {
      const i = store.get('invoice', a.ownerId);
      return i && !i.deletedAt ? { label: i.number ?? 'Draft invoice', link: ['/invoices', i.id], kind: 'Invoice' } : null;
    }
    case 'requirement': {
      const r = store.get('requirement', a.ownerId);
      return r && !r.deletedAt ? { label: `${r.ref} ${r.title}`, link: ['/projects', r.projectId, 'requirements'], kind: 'Requirement' } : null;
    }
    case 'expense': {
      const x = store.get('expense', a.ownerId);
      return x && !x.deletedAt ? { label: `${x.vendor || x.category || 'Expense'} (${x.date})`, link: ['/invoices', 'expenses'], kind: 'Expense receipt' } : null;
    }
    case 'workspace':
      return null;
  }
}
