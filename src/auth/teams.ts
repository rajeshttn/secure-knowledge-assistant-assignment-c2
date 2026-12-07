import type { DocTeam, Team } from '../shared/types.js';

/**
 * The single place that decides which document teams a caller may see.
 * hr -> hr + all, finance -> finance + all, general -> all.
 * Anything unexpected gets the safest answer: only "all" documents.
 */
export function allowedDocTeams(team: Team | string): DocTeam[] {
  switch (team) {
    case 'hr':
      return ['hr', 'all'];
    case 'finance':
      return ['finance', 'all'];
    case 'general':
      return ['all'];
    default:
      return ['all'];
  }
}
