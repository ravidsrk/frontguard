/**
 * Sibling entry for the optional stages: the AI analysis of changes (`config.ai`), AI CSS fixes with their check in a sandbox
 * (`config.generateFixes`), the image upload (`config.imageUpload`), the model and the designs of
 * judge mode and the settings that Storybook stories carry. Loaded lazily, when one of them is on.
 */
export { analyzeWithAI } from '../diff/ai-vision.js';
export { generateFix, FIX_CATEGORIES } from '../diff/ai-fix.js';
export { judgeScreenshot } from '../diff/model-judge.js';
export { fetchDesignReference } from '../plugins/figma.js';
export { verifyFix } from './verify-fix.js';
export { uploadImages } from '../storage/upload-stage.js';
export { FixPatternDB, contextHashFor } from '../storage/fix-patterns.js';
export { resolveStoryFrontguardParameters } from '../discovery/storybook-parameters.js';
