import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const readSource = (relativePath: string) =>
    fs.readFileSync(path.resolve(process.cwd(), relativePath), 'utf-8');

describe('DashboardLoadOptimization — Phase 3 Frontend Calling Patterns', () => {
    describe('SystemAdmin_Dashboard (FE-1, FE-2, FE-3, FE-4)', () => {
        const src = readSource('src/Pages/SystemAdmin_Dashboard/SystemAdmin_Dashboard.tsx');

        it('FE-1: fetchAwaitingReview uses targeted status=2 and isOverdue=true queries with pageSize=25 instead of pageSize=500', () => {
            const fnStart = src.indexOf('const fetchAwaitingReview');
            const fnSlice = src.slice(fnStart, fnStart + 1000);
            expect(fnSlice).not.toContain('pageSize: 500');
            expect(fnSlice).toContain("api.get('/api/Task', { pageNumber: 1, pageSize: 25, status: 2 })");
            expect(fnSlice).toContain("api.get('/api/Task', { pageNumber: 1, pageSize: 25, isOverdue: true })");
        });

        it('FE-2: activity logs mount immediately when filters are empty and poll on a single 30s interval', () => {
            expect(src).not.toContain('15000');
            expect(src).toContain('if (!hasActiveFilters)');
            expect(src).toContain('fetchActivityLogs(1);');
        });

        it('FE-3: /api/Role is fetched once on mount and /api/reports/filter-options is lazy-loaded on reports tab', () => {
            expect(src).toContain('reportFilterOptionsLoadedRef');
            expect(src).toContain("if (activeTab !== 'reports' || reportFilterOptionsLoadedRef.current) return;");
            expect(src).toMatch(/useEffect\(\(\)\s*=>\s*\{\s*fetchBackendRoles\(\);\s*\},\s*\[\]\);/);
        });

        it('FE-4: /api/Auth/me is skipped on mount when firstName, lastName, and email are cached in localStorage', () => {
            expect(src).toContain('const hasCachedProfile = Boolean(');
            expect(src).toContain('if (hasCachedProfile) return;');
        });
    });

    describe('OpAdmin_Dashboard (FE-1, FE-4)', () => {
        const src = readSource('src/Pages/OpAdmin_Dashboard/OpAdmin_Dashboard.tsx');

        it('FE-1: fetchAwaitingReview uses targeted status=2 and isOverdue=true queries with pageSize=25 instead of pageSize=100', () => {
            const fnStart = src.indexOf('const fetchAwaitingReview');
            const fnSlice = src.slice(fnStart, fnStart + 1000);
            expect(fnSlice).not.toContain('pageSize: 100');
            expect(fnSlice).toContain("api.get('/api/Task', { pageNumber: 1, pageSize: 25, status: 2 })");
            expect(fnSlice).toContain("api.get('/api/Task', { pageNumber: 1, pageSize: 25, isOverdue: true })");
        });

        it('FE-4: /api/Auth/me is skipped on mount when firstName, lastName, and email are cached in localStorage', () => {
            expect(src).toContain('const hasCachedProfile = Boolean(');
            expect(src).toContain('if (hasCachedProfile) return;');
        });
    });

    describe('OpEmployee_Dashboard (FE-4)', () => {
        const src = readSource('src/Pages/OpEmployee_Dashboard/OpEmployee_Dashboard.tsx');

        it('FE-4: skips /api/Auth/me when cached and does not eagerly call fetchActivityLogs(1) on initial mount', () => {
            expect(src).toContain('const hasCachedProfile = Boolean(');
            expect(src).toContain('if (hasCachedProfile) {');
            const mountStart = src.indexOf("localStorage.getItem('employeeId')");
            const mountSlice = src.slice(mountStart, mountStart + 2500);
            expect(mountSlice).not.toContain('fetchActivityLogs(1)');
        });
    });

    describe('BiomarkerDashboard (FE-5)', () => {
        const src = readSource('src/Pages/EmergingTechAI/BiomarkerDashboard.tsx');

        it('FE-5: consolidates dropdown fetches into Promise.allSettled with a 2-minute TTL cache', () => {
            expect(src).toContain('BIOMARKER_OPTIONS_TTL_MS = 2 * 60 * 1000');
            expect(src).toContain('biomarkerDropdownCache');
            expect(src).toContain('Promise.allSettled([');
        });
    });
});
