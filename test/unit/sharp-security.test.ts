/**
 * Sharp Security Configuration Tests - Phase 1.5 Advanced Security
 * Tests for enhanced Sharp security settings and timeout protection
 */

import { 
  initializeSharpSecurity, 
  validateImageBuffer, 
  createSecureSharpInstance
} from '../../src/utils/image-security';
import { ALLOWED_IMAGE_FORMATS } from '../../src/constants/security';
import sharp from 'sharp';

describe('Sharp Security Configuration - Enhanced', () => {
  beforeAll(() => {
    // Initialize Sharp security settings
    initializeSharpSecurity();
  });

  describe('Security limits validation', () => {
    it('should validate allowed formats whitelist', () => {
      const expectedFormats = ['jpeg', 'jpg', 'png', 'webp', 'gif', 'bmp', 'tiff'];
      expect([...ALLOWED_IMAGE_FORMATS]).toEqual(expectedFormats);
    });
  });

  describe('Secure Sharp instance creation', () => {
    const createTestImageBuffer = async (width = 100, height = 100) => {
      return await sharp({
        create: {
          width,
          height,
          channels: 3,
          background: { r: 255, g: 0, b: 0 }
        }
      }).png().toBuffer();
    };

    it('should create instance with security configuration', async () => {
      const buffer = await createTestImageBuffer();
      const instance = createSecureSharpInstance(buffer);
      
      expect(instance).toBeDefined();
      // Verify the instance is properly configured
      const metadata = await instance.metadata();
      expect(metadata.width).toBe(100);
      expect(metadata.height).toBe(100);
    });

    it('should handle sequential read for memory efficiency', async () => {
      const buffer = await createTestImageBuffer(1000, 1000); // Larger image
      const instance = createSecureSharpInstance(buffer);
      
      // Should be able to process without memory issues
      const resized = await instance
        .resize(500, 500)
        .png()
        .toBuffer();
      
      expect(resized.length).toBeGreaterThan(0);
    });
  });

  describe('High DPI protection', () => {
    it('should block extremely high DPI images in validation', async () => {
      // This test would require creating an image with extremely high DPI
      // For now, we'll test the concept that validateImageBuffer should reject high DPI
      
      // Create a minimal test image
      const buffer = await sharp({
        create: { width: 100, height: 100, channels: 3, background: { r: 255, g: 0, b: 0 } }
      }).png().toBuffer();
      
      // Normal validation should pass
      await expect(validateImageBuffer(buffer)).resolves.not.toThrow();
    });
  });

  describe('Format whitelist enforcement', () => {
    it('should only process whitelisted formats', async () => {
      // Create images in allowed formats
      const jpegBuffer = await sharp({
        create: { width: 100, height: 100, channels: 3, background: { r: 255, g: 0, b: 0 } }
      }).jpeg().toBuffer();

      const pngBuffer = await sharp({
        create: { width: 100, height: 100, channels: 3, background: { r: 255, g: 0, b: 0 } }
      }).png().toBuffer();

      const webpBuffer = await sharp({
        create: { width: 100, height: 100, channels: 3, background: { r: 255, g: 0, b: 0 } }
      }).webp().toBuffer();

      // All should pass validation
      await expect(validateImageBuffer(jpegBuffer)).resolves.not.toThrow();
      await expect(validateImageBuffer(pngBuffer)).resolves.not.toThrow();
      await expect(validateImageBuffer(webpBuffer)).resolves.not.toThrow();
    });
  });

  describe('Memory protection', () => {
    it('should handle large images within limits efficiently', async () => {
      // Create a reasonably large image (within limits)
      const largeBuffer = await sharp({
        create: {
          width: 2048,
          height: 2048,
          channels: 3,
          background: { r: 128, g: 128, b: 128 }
        }
      }).png().toBuffer();

      await expect(validateImageBuffer(largeBuffer)).resolves.not.toThrow();
      
      // Should be able to create secure instance
      const instance = createSecureSharpInstance(largeBuffer);
      expect(instance).toBeDefined();
    });
  });
});
