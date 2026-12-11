import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

// Defect #94: both task-creation entry points must send integration context to
// POST /api/Duplicate/check, and the OpAdmin duplicate modal must use the enriched
// match fields instead of one GET /api/Task/{id} per match.
// Source-contract tests: the creation flows are multi-step wizards inside very large pages.

const readSource = (relativePath: string) =>
    fs.readFileSync(path.resolve(process.cwd(), relativePath), 'utf-8');

const sliceFrom = (src: string, marker: string, length: number) => {
    const start = src.indexOf(marker);
    expect(start, `marker not found: ${marker}`).toBeGreaterThanOrEqual(0);
    return src.slice(start, start + length);
};

describe('AIAssignmentView — duplicate check integration context', () => {
    const src = readSource('src/Pages/EmergingTechAI/AIAssignmentView.tsx');
    const builder = sliceFrom(src, 'const buildDuplicateCheckContext', 2200);

    it('sends the context builder output with the duplicate check request', () => {
        const call = sliceFrom(src, "api.post('/api/Duplicate/check'", 260);
        expect(call).toContain('title: payload.title');
        expect(call).toContain('description: payload.description');
        expect(call).toContain('...buildDuplicateCheckContext()');
    });

    it('DMS Pre-Delivery sends waybill as externalReferenceKey plus a numeric dmsOrderId', () => {
        expect(builder).toContain("integrationSource: 'dms_pre_delivery'");
        expect(builder).toContain('externalReferenceKey: String(dmsMeta.dmsWaybillNo)');
        expect(builder).toContain('dmsOrderId: orderId');
        expect(builder).toContain('Number.isInteger(orderId) && orderId > 0');
    });

    it('FOMS Endorsement, Liquidation and Collection send their record key', () => {
        expect(builder).toContain("integrationSource: 'foms_endorsement'");
        expect(builder).toContain('externalReferenceKey: initialIntegration.item.invoiceNumber');
        expect(builder).toContain("integrationSource: 'foms_liquidation'");
        expect(builder).toContain('externalReferenceKey: initialIntegration.item.requestId');
        expect(builder).toContain("integrationSource: 'foms_collection'");
    });

    it('sends excludeTaskId only for valid GUID placeholder ids', () => {
        expect(src).toContain('const GUID_PATTERN =');
        expect(builder).toContain('GUID_PATTERN.test(id)');
        expect(builder).toContain('...asGuid(initialIntegration.item.taskId)');
        expect(builder).toContain('...asGuid(initialIntegration.item.starsTaskId)');
    });

    it('FOMS client sends only the source (text similarity scope) and regular tasks send no context', () => {
        expect(builder).toContain("return { integrationSource: 'foms_client' };");
        expect(builder).toMatch(/default:\s*return \{\};/);
    });

    it('no longer carries the unreachable duplicate foms_collection prefill blocks', () => {
        const occurrences = src.split("initialIntegration.source === 'foms_collection'").length - 1;
        // Remaining uses: the single reachable prefill block only (no dead copies).
        const prefillBlocks = src.match(/if \(initialIntegration\.source === 'foms_collection'\) \{/g) ?? [];
        expect(prefillBlocks.length).toBeLessThanOrEqual(1);
        expect(occurrences).toBeGreaterThanOrEqual(1);
    });

    it('types the enriched DuplicateMatchDTO fields as optional', () => {
        const dto = sliceFrom(src, 'interface DuplicateMatchDTO', 500);
        expect(dto).toContain('taskNumber?:');
        expect(dto).toContain('assigneeName?:');
    });
});

describe('OpAdmin_Dashboard — duplicate check context and N+1 elimination', () => {
    const src = readSource('src/Pages/OpAdmin_Dashboard/OpAdmin_Dashboard.tsx');

    it('builds DMS and FOMS endorsement context and spreads it into the check request', () => {
        const builder = sliceFrom(src, 'const buildDuplicateCheckContext', 1100);
        expect(builder).toContain("integrationSource: 'dms_pre_delivery'");
        expect(builder).toContain('externalReferenceKey: String(del.dmsWaybillNo)');
        expect(builder).toContain('dmsOrderId: orderId');
        expect(builder).toContain("integrationSource: 'foms_endorsement'");
        expect(builder).toContain('return {};');

        const call = sliceFrom(src, "api.post('/api/Duplicate/check'", 260);
        expect(call).toContain('...buildDuplicateCheckContext(data as any)');
    });

    it('fetchDuplicateDetails uses enriched fields and skips GET /api/Task/{id} when all matches are enriched', () => {
        const fn = sliceFrom(src, 'const fetchDuplicateDetails', 3200);
        expect(fn).toContain('m.description != null && m.priority != null');
        expect(fn).toContain('m.taskNumber');
        expect(fn).toContain('m.assigneeName');

        const allEnrichedIdx = fn.indexOf('if (matches.every(isEnriched))');
        const fetchIdx = fn.indexOf('api.get(`/api/Task/${m.taskId}`)');
        expect(allEnrichedIdx).toBeGreaterThanOrEqual(0);
        expect(fetchIdx).toBeGreaterThan(allEnrichedIdx);
        // early return happens before any request is made
        expect(fn.slice(allEnrichedIdx, fetchIdx)).toContain('return;');
    });

    it('keeps the per-task fallback only for matches missing enriched fields', () => {
        const fn = sliceFrom(src, 'const fetchDuplicateDetails', 3200);
        expect(fn).toMatch(/isEnriched\(m\)\s*\?\s*Promise\.resolve\(null\)/);
    });
});
