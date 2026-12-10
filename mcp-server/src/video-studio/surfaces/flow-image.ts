import type { SurfaceMapEntry } from '../contracts.js';
import { flow } from './flow.js';

export const flowImage = (entry: SurfaceMapEntry) => flow('flow-image', entry);
