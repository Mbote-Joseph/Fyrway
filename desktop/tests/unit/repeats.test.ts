import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isRepeat, latestPerReminder, withoutRepeats } from '../../src/ipc/repeats';

test('repeat keys', () => {
  assert.equal(isRepeat('abc~r3@2026-11-24T10:30:00.000Z'), true);
  assert.equal(isRepeat('abc@2026-11-24T10:30:00.000Z'), false);
  assert.deepEqual(withoutRepeats([{ key: 'a@x' }, { key: 'a~r1@x' }]), [{ key: 'a@x' }]);
});

test('one alert per reminder after sleep', () => {
  const at = (m: number) => new Date(Date.UTC(2026, 10, 24, 10, m)).toISOString();
  const ids = latestPerReminder([
    { osId: 1, reminderId: 'a', at: at(0) },
    { osId: 2, reminderId: 'a', at: at(20) },
    { osId: 3, reminderId: 'a', at: at(10) },
    { osId: 4, reminderId: 'b', at: at(5) },
  ]);
  assert.deepEqual([...ids].sort(), [2, 4]);
});
