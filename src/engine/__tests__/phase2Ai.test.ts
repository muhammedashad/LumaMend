import { describe, expect, it } from 'vitest';
import { AI_MODEL_PROFILES } from '../modelLicenses';
import { pathToRouteId } from '@/seo/routes';

describe('Phase 2 AI Lab Profiles & Routes', () => {
  it('provides complete model profile metadata and permissive verified licenses', () => {
    expect(AI_MODEL_PROFILES.length).toBeGreaterThanOrEqual(8);
    for (const model of AI_MODEL_PROFILES) {
      expect(model.name.length).toBeGreaterThan(2);
      expect(model.source.length).toBeGreaterThan(3);
      expect(model.version.length).toBeGreaterThan(1);
      expect(model.license.length).toBeGreaterThan(2);
      expect(model.downloadSize.length).toBeGreaterThan(2);
      expect(model.supportedHardware.length).toBeGreaterThan(2);
      expect(model.supportedInputDimensions.length).toBeGreaterThan(2);
      // Verify no non-commercial or undisclosed placeholder license slipped in
      expect(model.commercialUse).toBe(true);
    }
  });

  it('resolves all Phase 2 AI routes cleanly', () => {
    expect(pathToRouteId('/background-remover')).toBe('background-remover');
    expect(pathToRouteId('/ai-image-enhancer')).toBe('ai-image-enhancer');
    expect(pathToRouteId('/object-cleanup')).toBe('object-cleanup');
    expect(pathToRouteId('/ocr')).toBe('ocr');
    expect(pathToRouteId('/ai-lab')).toBe('ai-lab');
  });
});
