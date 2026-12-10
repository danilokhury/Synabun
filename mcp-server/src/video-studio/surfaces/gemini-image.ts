import type { SurfaceMapEntry } from '../contracts.js';
import { gemini } from './gemini.js';

export const geminiImage = (entry: SurfaceMapEntry, mapVersion: string) => gemini('gemini-image', entry, mapVersion);
