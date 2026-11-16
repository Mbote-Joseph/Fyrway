import { describe, expect, it } from 'vitest';
import { defaultTaskClientId, fallbackTaskClientId, selfClientId, taskDefaults } from './defaults';

const WS = '0b6c8e2a-1f3d-4a5b-9c7e-123456789abc';

describe('selfClientId', () => {
  it('is a deterministic RFC 4122 v5 UUID that matches the server (uuid.uuid5)', () => {
    // python: uuid.uuid5(UUID('5f1c0a3e-7b2d-4c8e-9a41-2d6f0e9b7c15'), '0b6c8e2a-1f3d-4a5b-9c7e-123456789abc')
    expect(selfClientId(WS)).toBe('7065926c-ef1c-59e9-9d4a-72f39076e5d4');
    expect(selfClientId(WS)).toBe(selfClientId(WS));
    expect(selfClientId(WS.toUpperCase())).toBe(selfClientId(WS));
    expect(selfClientId(WS)).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it('differs per workspace and from the workspace id', () => {
    const other = '3e1f2a4b-5c6d-4e7f-8a9b-0c1d2e3f4a5b';
    expect(selfClientId(other)).not.toBe(selfClientId(WS));
    expect(selfClientId(WS)).not.toBe(WS);
  });
});

describe('task client defaults', () => {
  it('uses the project default client, else self for own-work projects, else none', () => {
    expect(defaultTaskClientId({ type: 'freelance', clientId: 'c1', workspaceId: WS })).toBe('c1');
    expect(defaultTaskClientId({ type: 'thesis', clientId: null, workspaceId: WS })).toBe(selfClientId(WS));
    expect(defaultTaskClientId({ type: 'personal', clientId: null, workspaceId: WS })).toBe(selfClientId(WS));
    expect(defaultTaskClientId({ type: 'freelance', clientId: null, workspaceId: WS })).toBeNull();
    expect(fallbackTaskClientId({ clientId: null }, WS)).toBe(selfClientId(WS));
    expect(taskDefaults('p1', 'c9').clientId).toBe('c9');
  });
});
