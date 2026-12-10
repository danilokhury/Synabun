import type { SurfaceMapEntry } from '../contracts.js';
import { flow } from './flow.js';

export const flowVideo = (entry: SurfaceMapEntry) => flow('flow-video', entry);
