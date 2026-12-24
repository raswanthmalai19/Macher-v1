/**
 * Unit Tests for DocumentationGenerator
 * Requirements: 16.1, 16.2, 16.3, 16.4, 16.5, 16.6
 */

import { execSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { DocumentationGenerator } from '../../../pipeline/docs/DocumentationGenerator';

// Nothing in this file may run a real command
jest.mock('child_process', () => ({ execSync: jest.fn() }));

jest.mock('../../../pipeline/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

describe('DocumentationGenerator Unit Tests', () => {
  let folder: string;
  let generator: DocumentationGenerator;
  const read = (...parts: string[]) => fs.readFileSync(path.join(folder, ...parts), 'utf-8');

  beforeEach(() => {
    folder = fs.mkdtempSync(path.join(os.tmpdir(), 'macher-docs-'));
    generator = new DocumentationGenerator(folder);
    (execSync as unknown as jest.Mock).mockReset();
  });

  afterEach(() => {
    fs.rmSync(folder, { recursive: true });
  });

  test('should generate API docs from OpenAPI spec', async () => {
    const spec = path.join(folder, 'openapi.json');
    fs.writeFileSync(
      spec,
      JSON.stringify({
        info: { title: 'MACHER API', version: '1.0.0' },
        paths: { '/health': { get: { summary: 'Health check', responses: {} } } },
      })
    );

    const docs = await generator.generateApiDocs(spec);

    expect(docs.success).toBe(true);
    expect(read('api', 'API.md')).toContain('/health');
    expect(read('api', 'index.html')).toContain('MACHER API');
  });

  test('should say so when the OpenAPI spec is missing', async () => {
    const docs = await generator.generateApiDocs(path.join(folder, 'missing.json'));

    expect(docs.success).toBe(false);
    expect(docs.error).toContain('not found');
  });

  test('should generate architecture diagrams', async () => {
    const diagrams = await generator.generateArchitectureDiagrams('lib');

    expect(diagrams.success).toBe(true);
    expect(read('architecture', 'architecture.mmd')).toContain('graph TB');
  });

  test('should find links that lead nowhere', async () => {
    fs.writeFileSync(path.join(folder, 'here.md'), 'text');
    fs.writeFileSync(path.join(folder, 'README.md'), '[good](here.md) [bad](gone.md)');

    const result = await generator.validateDocumentationLinks(folder);

    expect(result.valid).toBe(false);
    expect(result.totalLinks).toBe(2);
    expect(result.brokenLinks).toHaveLength(1);
    expect(result.brokenLinks[0]).toContain('gone.md');
  });
});
