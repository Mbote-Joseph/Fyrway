import { describe, expect, it } from 'vitest';
import { checkPasscode, hashPasscode, lockoutSeconds, validPasscode } from './passcode';

describe('passcode', () => {
  it('hashes with a random salt and checks', async () => {
    const a = await hashPasscode('2468', 1000);
    const b = await hashPasscode('2468', 1000);
    expect(a.salt).not.toBe(b.salt);
    expect(a.hash).not.toBe(b.hash);
    expect(JSON.stringify(a)).not.toContain('2468');
    expect(await checkPasscode('2468', a)).toBe(true);
    expect(await checkPasscode('2469', a)).toBe(false);
  });
  it('accepts 4–12 digits only', () => {
    expect(validPasscode('1234')).toBe(true);
    expect(validPasscode('123')).toBe(false);
    expect(validPasscode('12ab')).toBe(false);
  });
  it('slows down repeated wrong tries', () => {
    expect([lockoutSeconds(4), lockoutSeconds(5), lockoutSeconds(6), lockoutSeconds(20)]).toEqual([0, 30, 60, 900]);
  });
});
