export interface CrashGuard {
  role: string;
  paths: { dir: string; blackbox: string; nodeReports: string; dumps: string; fallback: string };
  startedAt: number;
  box: unknown;
  readonly reported: string | null;
  note(kind: string, fields?: Record<string, unknown>): void;
  requestMiddleware(options?: { skip?: (route: string, req: any, res: any) => boolean }): (req: any, res: any, next: () => void) => void;
  reportFatal(error: unknown, origin?: string, options?: { terminal?: boolean; kind?: string; recovery?: Record<string, unknown> | null }): { ok: boolean; id?: string; jsonPath?: string; textPath?: string | null; error?: string };
  stopping(reason?: string): boolean;
  end(options?: { clean?: boolean; reason?: string; code?: number | null }): void;
}

export function startCrashGuard(options: {
  role: string;
  dataHome: string;
  app?: { version?: string; install?: string };
  mode?: 'worker' | 'inline' | 'none';
  [key: string]: any;
}): CrashGuard;
