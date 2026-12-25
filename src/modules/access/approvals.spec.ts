import { levelFor, needsSecond } from './approvals';

describe('When a second person has to agree', () => {
  it('follows the size of the team, whichever is more: picked or real', () => {
    expect(levelFor('auto', 'one', 1)).toBe('none');
    expect(levelFor(null, null, 1)).toBe('none');
    expect(levelFor('auto', 'one', 2)).toBe('important'); // somebody joined
    expect(levelFor('auto', 'few', 1)).toBe('important');
    expect(levelFor('auto', 'few', 10)).toBe('important');
    expect(levelFor('auto', 'few', 11)).toBe('all');
    expect(levelFor('auto', 'many', 1)).toBe('all');
  });
  it('what the business chose wins', () => {
    expect(levelFor('none', 'many', 40)).toBe('none');
    expect(levelFor('all', 'one', 1)).toBe('all');
  });
  it('an owner only waits where everything needs a second person', async () => {
    const ask = (choice: string, owner: boolean, what: 'routine' | 'important') => needsSecond({ query: async () => [{ choice, size: null, people: 5, owner, cashFrom: 0 }] } as any, 't', 'u', what);
    expect(await ask('important', true, 'important')).toBe(false);
    expect(await ask('important', false, 'important')).toBe(true);
    expect(await ask('important', false, 'routine')).toBe(false);
    expect(await ask('all', true, 'routine')).toBe(true);
    expect(await ask('none', false, 'important')).toBe(false);
  });
});
