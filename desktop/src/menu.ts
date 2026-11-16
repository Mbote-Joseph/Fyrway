import { app, Menu, type MenuItemConstructorOptions } from 'electron';

/**
 * Menu commands sent to the renderer as `menu:command` (string payload).
 * Bind in the UI with `window.fyrway.onMenuCommand((cmd) => …)`.
 */
export const MENU_COMMANDS = [
  'task.new', // ⌘N
  'project.new', // ⇧⌘N
  'search', // ⌘K
  'inbox.capture', // ⌘I  quick capture to Inbox
  'nav.today', // ⌘1
  'nav.inbox', // ⌘2
  'nav.projects', // ⌘3
  'nav.calendar', // ⌘4
  'nav.notes', // ⌘5
  'nav.clients', // ⌘6
  'nav.invoices', // ⌘7
  'nav.reports', // ⌘8
  'nav.settings', // ⌘9 and ⌘,
] as const;
export type MenuCommand = (typeof MENU_COMMANDS)[number];

const NAV: [MenuCommand, string][] = [
  ['nav.today', 'Today'],
  ['nav.inbox', 'Inbox'],
  ['nav.projects', 'Projects'],
  ['nav.calendar', 'Calendar'],
  ['nav.notes', 'Notes'],
  ['nav.clients', 'Clients'],
  ['nav.invoices', 'Invoices'],
  ['nav.reports', 'Reports'],
  ['nav.settings', 'Settings'],
];

export function buildMenu(send: (cmd: MenuCommand) => void, opts: { dev: boolean; newWindow: () => void }): Menu {
  const cmd = (label: string, accelerator: string, c: MenuCommand): MenuItemConstructorOptions => ({
    label,
    accelerator,
    click: () => send(c),
  });

  const template: MenuItemConstructorOptions[] = [
    {
      label: app.name,
      submenu: [
        { role: 'about' },
        { type: 'separator' },
        cmd('Settings…', 'Cmd+,', 'nav.settings'),
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    },
    {
      label: 'File',
      submenu: [
        cmd('New Task', 'Cmd+N', 'task.new'),
        cmd('New Project', 'Shift+Cmd+N', 'project.new'),
        cmd('Quick Capture to Inbox', 'Cmd+I', 'inbox.capture'),
        { type: 'separator' },
        { label: 'New Window', accelerator: 'Alt+Cmd+N', click: () => opts.newWindow() },
        { role: 'close' },
      ],
    },
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        cmd('Search…', 'Cmd+K', 'search'),
        { type: 'separator' },
        ...NAV.map(([c, label], i) => cmd(label, `Cmd+${i + 1}`, c)),
        { type: 'separator' },
        ...(opts.dev
          ? ([{ role: 'reload' }, { role: 'toggleDevTools' }, { type: 'separator' }] as MenuItemConstructorOptions[])
          : []),
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    { role: 'windowMenu' },
  ];
  return Menu.buildFromTemplate(template);
}
