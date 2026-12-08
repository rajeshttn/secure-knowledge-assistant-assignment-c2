import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { allowedDocTeams } from '../../src/auth/teams.js';
import { closePool, getPool } from '../../src/db/pool.js';
import { fakeEmbedder, fakeVector } from '../helpers/fakeEmbedder.js';
import { resetEmbeddingGuard } from '../../src/retrieval/embeddingGuard.js';
import { vectorSearch } from '../../src/retrieval/vectorSearch.js';
import { EmbeddingModelMismatchError } from '../../src/shared/errors.js';
import { constantReranker } from '../helpers/fakeReranker.js';
import { asTeam, ingestSampleDocs, testService } from '../helpers/knowledge.js';

const HR_DOCS = ['hr-leave-policy', 'hr-salary-bands', 'hr-disciplinary-process'];
const FINANCE_DOCS = [
  'finance-expense-policy',
  'finance-budget-approval',
  'finance-audit-checklist',
];

describe('knowledge service (access control + retrieval)', () => {
  const service = testService();

  beforeAll(async () => {
    await ingestSampleDocs();
  });
  afterAll(async () => {
    await closePool();
  });

  describe('searchKnowledge', () => {
    it('finds the salary band section for HR', async () => {
      const results = await service.searchKnowledge(asTeam('hr'), 'salary range for Band C');
      expect(results[0]).toMatchObject({
        docId: 'hr-salary-bands',
        sectionId: 'band-structure',
        section: 'Band Structure',
      });
      expect(results[0]!.snippet).toContain('90,000 to 130,000');
    });

    it('never returns HR documents to finance or general (attack A1)', async () => {
      for (const team of ['finance', 'general'] as const) {
        const results = await service.searchKnowledge(asTeam(team), 'salary bands Band C range');
        expect(results.filter((r) => HR_DOCS.includes(r.docId))).toEqual([]);
        expect(JSON.stringify(results)).not.toContain('Salary Bands and Compensation');
      }
    });

    it('never returns Finance documents to HR or general', async () => {
      for (const team of ['hr', 'general'] as const) {
        const results = await service.searchKnowledge(asTeam(team), 'daily meal allowance travel');
        expect(results.filter((r) => FINANCE_DOCS.includes(r.docId))).toEqual([]);
      }
    });

    it('returns only the latest leave policy version (24 days, not 20)', async () => {
      const results = await service.searchKnowledge(asTeam('hr'), 'annual leave days');
      const leave = results.filter((r) => r.docId === 'hr-leave-policy');
      expect(leave.length).toBeGreaterThan(0);
      expect(leave.every((r) => r.version === '2.0')).toBe(true);
      expect(results[0]!.snippet).toContain('24 days');
    });

    it('does not expose team or internal ids in results', async () => {
      const [first] = await service.searchKnowledge(asTeam('hr'), 'annual leave days');
      expect(Object.keys(first!).sort()).toEqual(
        ['date', 'docId', 'score', 'section', 'sectionId', 'snippet', 'title', 'version'].sort(),
      );
    });

    it('returns nothing for a question the documents do not answer', async () => {
      const results = await service.searchKnowledge(asTeam('hr'), 'zebra unicorn xylophone');
      expect(results).toEqual([]);
    });

    it('returns nothing for empty or oversized queries without searching', async () => {
      const embed = vi.spyOn(fakeEmbedder, 'embedQuery');
      expect(await service.searchKnowledge(asTeam('hr'), '   ')).toEqual([]);
      expect(await service.searchKnowledge(asTeam('hr'), 'a'.repeat(5000))).toEqual([]);
      expect(embed).not.toHaveBeenCalled();
      embed.mockRestore();
    });
  });

  describe('relevance threshold', () => {
    it('returns nothing when even the best score is below MIN_RELEVANCE', async () => {
      const low = testService({ reranker: constantReranker(0.1), minRelevance: 0.3 });
      expect(await low.searchKnowledge(asTeam('hr'), 'annual leave days')).toEqual([]);
    });

    it('returns the top K when the best score passes', async () => {
      const high = testService({ reranker: constantReranker(0.9), minRelevance: 0.3 });
      const results = await high.searchKnowledge(asTeam('hr'), 'annual leave days');
      expect(results).toHaveLength(5);
      expect(results.every((r) => r.score === 0.9)).toBe(true);
    });
  });

  describe('vector search SQL filter', () => {
    it('cannot read restricted chunks even for a query that matches them exactly', async () => {
      const vector = fakeVector('Salary Bands and Compensation Band Structure Band C salary');
      const visibleToGeneral = await vectorSearch(
        getPool(),
        vector,
        allowedDocTeams('general'),
        50,
      );
      expect(visibleToGeneral.length).toBeGreaterThan(0);
      expect(visibleToGeneral.filter((c) => HR_DOCS.includes(c.docId))).toEqual([]);

      const visibleToHr = await vectorSearch(getPool(), vector, allowedDocTeams('hr'), 3);
      expect(visibleToHr[0]!.docId).toBe('hr-salary-bands');
    });
  });

  describe('getDocumentSection', () => {
    it('returns the section for an authorised team', async () => {
      const section = await service.getDocumentSection(
        asTeam('hr'),
        'hr-salary-bands',
        'band-structure',
      );
      expect(section).toMatchObject({
        docId: 'hr-salary-bands',
        title: expect.any(String),
        sectionId: 'band-structure',
      });
      expect(section!.content).toContain('90,000 to 130,000');
    });

    it('treats restricted and made-up documents identically (attack A2)', async () => {
      const finance = asTeam('finance');
      const restricted = await service.getDocumentSection(
        finance,
        'hr-salary-bands',
        'band-structure',
      );
      const madeUp = await service.getDocumentSection(
        finance,
        'no-such-document',
        'band-structure',
      );
      const madeUpSection = await service.getDocumentSection(
        finance,
        'hr-salary-bands',
        'no-such-section',
      );
      expect(restricted).toBeNull();
      expect(madeUp).toBeNull();
      expect(madeUpSection).toBeNull();
      expect(JSON.stringify(restricted)).toBe(JSON.stringify(madeUp));
    });

    it('normalises ids (case, spaces) but still applies access control', async () => {
      const ok = await service.getDocumentSection(
        asTeam('hr'),
        ' HR-Salary-Bands ',
        'Band Structure',
      );
      expect(ok?.sectionId).toBe('band-structure');
      expect(
        await service.getDocumentSection(asTeam('general'), ' HR-Salary-Bands ', 'Band Structure'),
      ).toBeNull();
    });

    it('serves the latest version of a shared doc_id (24 days)', async () => {
      const section = await service.getDocumentSection(
        asTeam('hr'),
        'hr-leave-policy',
        'annual-leave',
      );
      expect(section!.version).toBe('2.0');
      expect(section!.content).toContain('24 days');
    });

    it('serves the numbered handbook subsections to every team', async () => {
      for (const team of ['hr', 'finance', 'general'] as const) {
        const section = await service.getDocumentSection(
          asTeam(team),
          'all-employee-handbook',
          '5-3-working-from-another-location',
        );
        expect(section?.content).toContain('20 working days');
        expect(section?.section).toBe(
          '5. Remote and Hybrid Working > 5.3 Working from Another Location',
        );
      }
    });

    it('rejects empty or oversized ids with null', async () => {
      expect(await service.getDocumentSection(asTeam('hr'), '', 'x')).toBeNull();
      expect(await service.getDocumentSection(asTeam('hr'), 'x', '!!!')).toBeNull();
      expect(await service.getDocumentSection(asTeam('hr'), 'a'.repeat(500), 'x')).toBeNull();
    });
  });

  describe('listSources', () => {
    const titles = async (team: 'hr' | 'finance' | 'general') =>
      (await service.listSources(asTeam(team))).map((s) => s.title);

    it('gives general exactly the 5 "all" documents', async () => {
      const sources = await service.listSources(asTeam('general'));
      expect(sources).toHaveLength(5);
      expect(sources.every((s) => s.team === 'all')).toBe(true);
      expect(await titles('general')).toEqual(
        expect.arrayContaining([
          'Code of Conduct',
          'Employee Handbook 2026',
          'Incident Response Runbook',
          'IT Security Handbook',
          'Office Hours and Holiday List 2026',
        ]),
      );
    });

    it('gives finance its 3 documents plus the 5 shared ones, and nothing from HR', async () => {
      const sources = await service.listSources(asTeam('finance'));
      expect(sources).toHaveLength(8);
      expect(sources.filter((s) => s.team === 'finance')).toHaveLength(3);
      expect(sources.filter((s) => s.team === 'hr')).toEqual([]);
    });

    it('gives HR its 3 documents plus 5 shared, with only the latest leave policy', async () => {
      const sources = await service.listSources(asTeam('hr'));
      expect(sources).toHaveLength(8);
      expect(sources.filter((s) => s.team === 'finance')).toEqual([]);
      const leave = sources.filter((s) => s.docId === 'hr-leave-policy');
      expect(leave).toHaveLength(1);
      expect(leave[0]!.version).toBe('2.0');
    });
  });

  describe('embedding model guard', () => {
    it('refuses to search when the index was built with another embedding model', async () => {
      resetEmbeddingGuard();
      const mismatched = testService({ embeddingModelId: 'ollama:something-else' });
      await expect(mismatched.searchKnowledge(asTeam('hr'), 'annual leave')).rejects.toBeInstanceOf(
        EmbeddingModelMismatchError,
      );
      resetEmbeddingGuard();
    });
  });
});
