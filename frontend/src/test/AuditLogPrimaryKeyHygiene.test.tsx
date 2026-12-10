import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const readSource = (relativePath: string) =>
    fs.readFileSync(path.resolve(process.cwd(), relativePath), 'utf-8');

// Audit / Activity Log tables must never show database primary keys (truncated or whole):
// the Actor cell shows name and role only, the Target cell shows the entity type only.
const dashboards = [
    'src/Pages/SystemAdmin_Dashboard/SystemAdmin_Dashboard.tsx',
    'src/Pages/OpAdmin_Dashboard/OpAdmin_Dashboard.tsx',
    'src/Pages/OpEmployee_Dashboard/OpEmployee_Dashboard.tsx',
];

describe('Audit Log primary key hygiene', () => {
    describe.each(dashboards)('%s', (file) => {
        const src = readSource(file);

        it('does not render a truncated actor user id', () => {
            expect(src).not.toMatch(/log\.userId\)?\.slice\(0,\s*8\)/);
            expect(src).not.toContain('{shortId}');
        });

        it('does not render a truncated target entity id', () => {
            expect(src).not.toMatch(/log\.targetEntityId\)?\.slice\(0,\s*8\)/);
            expect(src).not.toContain('ID: {affectedId}');
            expect(src).not.toContain('ID: {affectedRecord[1]}');
        });

        it('does not append a (#guid) snippet to generated activity descriptions', () => {
            expect(src).not.toContain('idSnippet');
        });
    });
});
