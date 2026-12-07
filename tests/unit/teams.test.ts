import { describe, expect, it } from 'vitest';
import { allowedDocTeams } from '../../src/auth/teams.js';

describe('allowedDocTeams', () => {
  it.each([
    ['hr', ['hr', 'all']],
    ['finance', ['finance', 'all']],
    ['general', ['all']],
  ])('%s sees %j', (team, expected) => {
    expect(allowedDocTeams(team)).toEqual(expected);
  });

  it('gives unknown teams the safest default (all only)', () => {
    expect(allowedDocTeams('admin')).toEqual(['all']);
    expect(allowedDocTeams('')).toEqual(['all']);
  });
});
