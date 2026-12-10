import type { SurfaceMapEntry } from '../contracts.js';
import { gemini } from './gemini.js';

export const geminiVideo = (entry: SurfaceMapEntry, mapVersion: string) => gemini('gemini-video', entry, mapVersion);
