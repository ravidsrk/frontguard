/**
 * Sibling entry for the optional stages: AI CSS fixes with their check in a sandbox
 * (`config.generateFixes`) and the image upload (`config.imageUpload`). Loaded lazily
 * by `pipeline-run.ts` when one of them is on.
 */
export { generateFix, FIX_CATEGORIES } from '../diff/ai-fix.js';
export { verifyFix } from './verify-fix.js';
export { uploadImages } from '../storage/upload-stage.js';
export { FixPatternDB, contextHashFor } from '../storage/fix-patterns.js';
