/**
 * Property-Based Tests for Documentation Generator
 * 
 * Requirements: 16.6
 */

import * as fc from 'fast-check';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { DocumentationGenerator } from '../../../pipeline/docs/DocumentationGenerator';

jest.mock('../../../pipeline/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

describe('Documentation Generator Property Tests', () => {
  /**
   * Property 75: Documentation metadata
   * Validates: Requirements 16.6
   */
  test('Property 75: published documentation should include version, commit and timestamp', async () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'macher-docs-'));
    const generator = new DocumentationGenerator(folder);
    try {
      await fc.assert(
        fc.asyncProperty(
          fc.record({
            version: fc.stringMatching(/^[0-9]{1,2}\.[0-9]{1,2}\.[0-9]{1,2}$/),
            deploymentTimestamp: fc.date({
              min: new Date('2020-01-01'),
              max: new Date('2040-01-01'),
              noInvalidDate: true,
            }),
            environment: fc.constantFrom('dev', 'staging', 'production'),
            commitHash: fc.hexaString({ minLength: 7, maxLength: 40 }),
          }),
          async (metadata) => {
            const result = await generator.publishDocumentation(metadata, folder);

            expect(result.success).toBe(true);
            const page = fs.readFileSync(path.join(result.outputPath, 'index.html'), 'utf-8');
            expect(page).toContain(`<td>${metadata.version}</td>`);
            expect(page).toContain(`<td>${metadata.environment}</td>`);
            expect(page).toContain(`<td>${metadata.commitHash}</td>`);
            expect(page).toContain(metadata.deploymentTimestamp.toISOString());
          }
        ),
        { numRuns: 50 }
      );
    } finally {
      fs.rmSync(folder, { recursive: true });
    }
  });
});
