import type { SurfaceAdapter, SurfaceMapEntry } from '../contracts.js';
import { failure } from './kit.js';

export function declared(id: string, entry: SurfaceMapEntry): SurfaceAdapter {
  const error = () => failure(id, 'NOT_IMPLEMENTED', 'This operation has no verified implementation on this surface.');
  const unsupported = async (): Promise<never> => {
    throw error();
  };
  return {
    id,
    kind: entry.kind,
    capabilities: entry.capabilities,
    probe: async () => ({ ok: false, error: error() }),
    quota: unsupported,
    generateImage: unsupported,
    generateVideo: unsupported,
    status: unsupported,
    download: unsupported,
  };
}
