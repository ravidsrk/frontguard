/**
 * Sibling entry for the optional stages: AI CSS fixes with their check in a sandbox
 * (`config.generateFixes`), the image upload (`config.imageUpload`) and the model of
 * judge mode. Loaded lazily, when one of them is on.
 */
export { generateFix, FIX_CATEGORIES } from '../diff/ai-fix.js';
export { judgeScreenshot } from '../diff/model-judge.js';
export { verifyFix } from './verify-fix.js';
export { uploadImages } from '../storage/upload-stage.js';
export { FixPatternDB, contextHashFor } from '../storage/fix-patterns.js';
