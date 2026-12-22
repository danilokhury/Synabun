/**
 * Video Studio: the shared contracts (step 0).
 *
 * Every slice of P1 to P3 imports this file and none owns it: a change is asked of the lead
 * (docs/video-studio/PLAN.md → Slices for P1 to P3). It holds types, constants and trivial guards only;
 * no feature logic. Each declaration points at the section of PLAN.md it comes from.
 *
 * The JSON Schemas that go with it:
 * - `core/project.schema.json`         the manifest, `project.json` (PLAN.md → Contracts → Manifest schema)
 * - `surfaces/surface-map.schema.json` the surface map (PLAN.md → Contracts → Surface map schema)
 */

// ─── Identifiers ─────────────────────────────────────────────────────────────

/** PLAN.md → Architecture → Rules ("Project ids, asset ids and job ids are generated, never taken as a path"). */
export const ID_PREFIXES = { project: 'vsp_', asset: 'vsa_', job: 'vsj_' } as const;

/** PLAN.md → Architecture → Rules: a generated id is its prefix and 16 lowercase hex digits. */
export const PROJECT_ID_PATTERN = /^vsp_[0-9a-f]{16}$/;
/** PLAN.md → Architecture → Rules. */
export const ASSET_ID_PATTERN = /^vsa_[0-9a-f]{16}$/;
/** PLAN.md → Architecture → Rules. */
export const JOB_ID_PATTERN = /^vsj_[0-9a-f]{16}$/;

/** A project id, `vsp_` + 16 hex. PLAN.md → Architecture → Rules. */
export type ProjectId = `vsp_${string}`;
/** An asset id, `vsa_` + 16 hex. PLAN.md → Architecture → Rules. */
export type AssetId = `vsa_${string}`;
/** A job id, `vsj_` + 16 hex. PLAN.md → Architecture → Rules. */
export type JobId = `vsj_${string}`;

/** True only for a well-formed project id. Use before an id reaches a path. PLAN.md → Architecture → Rules. */
export function isProjectId(value: unknown): value is ProjectId {
  return typeof value === 'string' && PROJECT_ID_PATTERN.test(value);
}
/** True only for a well-formed asset id. PLAN.md → Architecture → Rules. */
export function isAssetId(value: unknown): value is AssetId {
  return typeof value === 'string' && ASSET_ID_PATTERN.test(value);
}
/** True only for a well-formed job id. PLAN.md → Architecture → Rules. */
export function isJobId(value: unknown): value is JobId {
  return typeof value === 'string' && JOB_ID_PATTERN.test(value);
}

/**
 * The ids that live only inside one manifest (scenes, clips, segments, shots, …). They are names, never paths.
 * PLAN.md → Contracts → Manifest schema (`sc_01`, `cl_01`, `sg_01a`, `sh_014`, `cv_01a`, `ref_rider`, `ov_1`, `sht_…`).
 */
export const LOCAL_ID_PATTERNS = {
  scene: /^sc_[0-9a-z]{1,32}$/,
  clip: /^cl_[0-9a-z]{1,32}$/,
  segment: /^sg_[0-9a-z]{1,32}$/,
  shot: /^sh_[0-9a-z]{1,32}$/,
  coverage: /^cv_[0-9a-z]{1,32}$/,
  reference: /^ref_[0-9a-z_-]{1,48}$/,
  overlay: /^ov_[0-9a-z]{1,32}$/,
  version: /^ver_[0-9a-z]{1,32}$/,
  sheet: /^sht_[0-9a-z]{1,32}$/,
} as const;

// ─── Codes ───────────────────────────────────────────────────────────────────

/**
 * What a surface answers when it cannot do what was asked. The brief's five plus four.
 * PLAN.md → Contracts → Adapter interface (`SurfaceCode`); the map's `probeCodes`.
 */
export const SURFACE_CODES = [
  'NOT_SIGNED_IN',
  'QUOTA_EXHAUSTED',
  'UI_CHANGED',
  'GENERATION_BLOCKED',
  'DOWNLOAD_FAILED',
  'ONBOARDING_REQUIRED', // a first-use or consent screen stands in front: the owner's to accept (D16)
  'NEEDS_TRUSTED_INPUT', // the surface ignores untrusted input and this driver has no other (D11, D18)
  'NOT_AVAILABLE', //       the product has no such feature (ChatGPT video after Sora closed)
  'NOT_IMPLEMENTED', //     declared, no code behind it
] as const;

/** PLAN.md → Contracts → Adapter interface. */
export type SurfaceCode = (typeof SURFACE_CODES)[number];

/**
 * The codes of the studio itself, beside the surfaces' ones:
 * - `BUDGET_DOES_NOT_FIT`: the plan cannot fit what is left and the budget (PLAN.md → The planner, step 7.4)
 * - `GATE_OPEN`: a gate blocks this job (PLAN.md → P4 → Enforcement)
 * - `FFMPEG_MISSING`, `FFMPEG_LACKS`: no ffmpeg / ffprobe, or one without a needed filter or encoder (PLAN.md → P2,
 *   `media/tools.js`)
 * - `revision_conflict`: a write named an `expectedRevision` that is not the stored one, answered 409; lowercase as
 *   the Skills Service writes it (PLAN.md → Contracts → Manifest schema → Atomic)
 */
export const STUDIO_CODES = [
  'BUDGET_DOES_NOT_FIT',
  'GATE_OPEN',
  'FFMPEG_MISSING',
  'FFMPEG_LACKS',
  'revision_conflict',
  'CHEAPER_FIX_AVAILABLE',
  'FIX_NOT_APPROVED',
  'EDIT_HAS_CHANGES',
  'LAYER_INVALID',
  'REPAIR_UNSUPPORTED',
  'REPAIR_FAILED',
  'REPAIR_OUT_OF_RANGE',
  'VERSION_NOT_FOUND',
] as const;

/** PLAN.md → The planner, P2, P4, Contracts → Manifest schema. */
export type StudioCode = (typeof STUDIO_CODES)[number];

/** Every code a Video Studio answer can carry. */
export type VideoStudioCode = SurfaceCode | StudioCode;

/** PLAN.md → Contracts → Adapter interface. */
export function isSurfaceCode(value: unknown): value is SurfaceCode {
  return typeof value === 'string' && (SURFACE_CODES as readonly string[]).includes(value);
}

/** PLAN.md → Contracts → Adapter interface, and the studio's own codes. */
export function isVideoStudioCode(value: unknown): value is VideoStudioCode {
  return isSurfaceCode(value) || (typeof value === 'string' && (STUDIO_CODES as readonly string[]).includes(value));
}

/**
 * What an adapter throws or returns when a surface cannot go on. Text taken from a page is untrusted data: it is
 * stored and shown, never placed where a model reads instructions (PLAN.md → Architecture → Rules).
 * PLAN.md → Contracts → Adapter interface.
 */
export interface SurfaceError {
  code: SurfaceCode;
  surface: string;
  detail: string;
  /** The map target that was missing, for `UI_CHANGED` (e.g. `composer.send`). */
  target?: string;
  /** Untrusted page text, for `QUOTA_EXHAUSTED`. */
  resetText?: string;
  /** Untrusted page text (a refusal, a dialog's title). */
  pageText?: string;
}

/** PLAN.md → Contracts → Adapter interface ("throws SurfaceError"). */
export function isSurfaceError(value: unknown): value is SurfaceError {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  return isSurfaceCode(v.code) && typeof v.surface === 'string' && typeof v.detail === 'string';
}

/**
 * The studio's own errors (not a surface's). `missing` names the absent filters / encoders for `FFMPEG_LACKS`, `gate`
 * the gate for `GATE_OPEN`, `numbers` the plan's figures for `BUDGET_DOES_NOT_FIT`.
 * PLAN.md → The planner (step 7), P2 (`media/tools.js`), P4 (Enforcement).
 */
export interface StudioError {
  code: StudioCode;
  detail: string;
  missing?: string[];
  gate?: GateId;
  expectedRevision?: number;
  actualRevision?: number;
  numbers?: Record<string, number>;
}

// ─── Surfaces: capabilities, quota, requests, jobs ───────────────────────────

/** PLAN.md → Contracts → Adapter interface (`kind`). */
export type SurfaceKind = 'browser' | 'computer' | 'cli' | 'api';
/** What a surface makes. PLAN.md → Contracts → Surface map schema (`media`). */
export type Media = 'image' | 'video';
/** A stage of the pipeline that uses a surface. PLAN.md → Contracts → Adapter interface → Stage choice and fallback. */
export type Stage = 'image' | 'video';
/** What a person last confirmed about a surface. PLAN.md → Contracts → Surface map schema (`status`). */
export type SurfaceStatus = 'verified' | 'needs-trusted-input' | 'not-available' | 'not-signed-in' | 'declared';

/** The surfaces the plan names. A map may add others; code never branches on a model's name (D10). PLAN.md → Contracts → The adapters. */
export const KNOWN_SURFACE_IDS = [
  'gemini-image',
  'gemini-video',
  'flow-image',
  'flow-video',
  'chatgpt-video',
  'agy',
  'computer',
  'gemini-api',
] as const;
/** PLAN.md → Contracts → The adapters. */
export type KnownSurfaceId = (typeof KNOWN_SURFACE_IDS)[number];

/**
 * Static capabilities, read from the surface map. `perPrompt` and `clipSeconds` are always lists in the shipped map
 * (the draft had single numbers on Gemini). `width` / `height` / `fps` are the output measured on a generation, where
 * one was made. PLAN.md → Contracts → Adapter interface (`Capabilities`).
 */
export interface Capabilities {
  image: boolean;
  imageRefs: boolean;
  video: boolean;
  firstFrame: boolean;
  lastFrame: boolean;
  audio: boolean;
  /** 10 on gemini-image; null where it was not measured. */
  maxRefs: number | null;
  aspects: string[];
  /** Results per submission: [1] on Gemini, [1,2,3,4] on Flow. */
  perPrompt: number[];
  /** [10] on gemini-video, [4,6,8] on Flow's Veo 3.1 Lite. */
  clipSeconds?: number[];
  width?: number;
  height?: number;
  fps?: number;
}

/** One meter of a quota. `resetText` is untrusted page text. PLAN.md → Contracts → Adapter interface (`Quota`). */
export interface QuotaWindow {
  id: string;
  used?: number;
  remaining?: number;
  resetsAt?: string;
  resetText?: string;
}

/** Where a unit cost comes from. PLAN.md → Contracts → Adapter interface; PLAN.md → What Phase 0 measured. */
export type CostSource = 'measured' | 'documented' | 'unknown';

/** What a surface's meter says now. PLAN.md → Contracts → Adapter interface (`Quota`). */
export interface Quota {
  unit: 'percent' | 'credits' | 'count' | 'unknown';
  windows: QuotaWindow[];
  unitCost?: { image?: number; clip?: number; perSecond?: number; source: CostSource };
  readAt: string;
}

/** The roles an attached image plays. PLAN.md → Contracts → Adapter interface (`Reference`). */
export type ReferenceRole = 'style' | 'character' | 'object' | 'first-frame' | 'last-frame';

/** An asset attached to a generation; `path` is the server's staged copy. PLAN.md → Contracts → Adapter interface. */
export interface Reference {
  assetId: AssetId;
  path: string;
  role: ReferenceRole;
}

/** PLAN.md → Contracts → Adapter interface (`ImageRequest`). */
export interface ImageRequest {
  jobId: JobId;
  prompt: string;
  aspect: string;
  references: Reference[];
  count?: number;
  model?: string;
}

/** PLAN.md → Contracts → Adapter interface (`VideoRequest`). */
export interface VideoRequest {
  jobId: JobId;
  prompt: string;
  aspect: string;
  firstFrame?: Reference;
  lastFrame?: Reference;
  references?: Reference[];
  seconds?: number;
  model?: string;
  audio?: boolean;
}

/**
 * How a submitted generation is found again: the conversation's address and the response's index for a browser
 * surface (never "the last one"), the output folder for a CLI. PLAN.md → Contracts → Adapter interface; P1 → Details.
 */
export type BrowserLocator = { url: string; responseIndex: number };
/** PLAN.md → Contracts → Adapter interface. */
export type CliLocator = { cli: { outputDir: string } };
/** PLAN.md → Contracts → Adapter interface. */
export type GenerationLocator = BrowserLocator | CliLocator;

/** PLAN.md → Contracts → Adapter interface. */
export function isBrowserLocator(locator: GenerationLocator): locator is BrowserLocator {
  return typeof (locator as BrowserLocator).url === 'string';
}

/** Enough to find the result again after a restart. PLAN.md → Contracts → Adapter interface (`GenerationJob`). */
export interface GenerationJob {
  surface: string;
  jobId: JobId;
  media: Media;
  locator: GenerationLocator;
  submittedAt: string;
  mapVersion: string;
}

/** `refusalText` is untrusted page text. PLAN.md → Contracts → Adapter interface (`GenerationState`). */
export interface GenerationState {
  state: 'pending' | 'ready' | 'blocked';
  results?: number;
  refusalText?: string;
  modelReported?: string;
}

/** How a file got from the page to disk. PLAN.md → Contracts → Adapter interface; SURFACES.md → Downloads. */
export type DownloadMethod = 'video-src-range-fetch' | 'fetch-tee' | 'downloads-folder-matched' | 'cli-file';

/** A file on disk, checked. PLAN.md → Contracts → Adapter interface (`Downloaded`). */
export interface Downloaded {
  path: string;
  bytes: number;
  sha256: string;
  contentType: string;
  width?: number;
  height?: number;
  durationSeconds?: number;
  method: DownloadMethod;
}

/**
 * What `BrowserDriver.capture` reads (SURFACES.md → Downloads, way D). For a video: a ranged fetch of the job's
 * `<video>` address with credentials. For an image: a fetch wrapper installed before `click`, matching `urlPattern`.
 * The values come from the surface map's `download.capture`. PLAN.md → Contracts → Adapter interface (`capture`);
 * P1 (`browser/capture.js`).
 */
export interface CaptureSpec {
  media: Media;
  method: 'video-src-range-fetch' | 'fetch-tee';
  /** Which result element: the job's locator. */
  locator: BrowserLocator;
  /** CSS selector of the element whose source is read (video) or whose button is clicked (image). */
  selector?: string;
  /** For `fetch-tee`: the address pattern of the response that is the file. */
  urlPattern?: string;
  contentTypes: string[];
  /** Bytes per `evaluate` round trip; 700,000 keeps base64 under the 1,000,000-character limit. */
  rangeBytes?: number;
  waitSeconds?: number;
  /** A larger body is refused (R11). */
  maxBytes?: number;
}

/** A CSS-located element. The extension refuses selector engines with text (D2). PLAN.md → Contracts → Adapter interface. */
export interface DriverTarget {
  selector: string;
}

/**
 * The browser, reached through six verbs, plus what the server implements over them (`capture`, `locale`).
 * `trustedInput` is false for the extension, true for MoreLogin and SynaBun's Chromium (D2, D18).
 * PLAN.md → Contracts → Adapter interface (`BrowserDriver`).
 */
export interface BrowserDriver {
  readonly kind: 'browser';
  readonly trustedInput: boolean;
  navigate(url: string): Promise<{ url: string }>;
  /** At most 30 s, at most 1,000,000 characters back. */
  evaluate<T>(expression: string): Promise<T>;
  click(target: DriverTarget): Promise<void>;
  type(target: DriverTarget, text: string): Promise<void>;
  /** The server stages the files first. */
  upload(target: DriverTarget, files: string[]): Promise<void>;
  front(): Promise<{ visible: boolean }>;
  capture(spec: CaptureSpec, toFile: string, click?: () => Promise<void>): Promise<Downloaded>;
  locale(): Promise<string>;
}

/** The six verbs of D2. PLAN.md → Decision log D2. */
export const BROWSER_VERBS = ['navigate', 'evaluate', 'click', 'type', 'upload', 'front'] as const;
/** PLAN.md → Decision log D2. */
export type BrowserVerb = (typeof BROWSER_VERBS)[number];

/**
 * A CLI surface's driver (`agy`): the binary is resolved by `cliResolver`, run with an argument array (never a
 * shell), bounded in time. The plan names `CliDriver` without a shape; this is the smallest one the `agy` row needs.
 * PLAN.md → Contracts → Adapter interface (`AdapterContext.driver`); surface map `agy`.
 */
export interface CliDriver {
  readonly kind: 'cli';
  readonly binary: string;
  run(args: string[], options?: { timeoutMs?: number; cwd?: string }): Promise<{ code: number | null; stdout: string; stderr: string }>;
}

/** PLAN.md → Contracts → Adapter interface (`AdapterContext.driver`). */
export type SurfaceDriver = BrowserDriver | CliDriver;

/** What every adapter call gets. PLAN.md → Contracts → Adapter interface (`AdapterContext`). */
export interface AdapterContext {
  /** This surface's entry of the surface map, with `inherits` resolved and the override merged. */
  map: SurfaceMapEntry;
  driver: SurfaceDriver;
  clock: { now(): number; sleep(ms: number): Promise<void> };
  /** Goes to the job's log. */
  note(event: { step: string; detail?: string }): void;
  signal: AbortSignal;
}

/** PLAN.md → Contracts → Adapter interface (`probe`). */
export type ProbeResult = { ok: true; account?: { plan?: string } } | { ok: false; error: SurfaceError };

/** One adapter per surface. PLAN.md → Contracts → Adapter interface (`SurfaceAdapter`). */
export interface SurfaceAdapter {
  /** 'gemini-image', 'flow-video', … */
  readonly id: string;
  readonly kind: SurfaceKind;
  readonly capabilities: Capabilities;
  probe(ctx: AdapterContext): Promise<ProbeResult>;
  quota(ctx: AdapterContext): Promise<Quota>;
  /** Submits; throws a SurfaceError. */
  generateImage(ctx: AdapterContext, req: ImageRequest): Promise<GenerationJob>;
  generateVideo(ctx: AdapterContext, req: VideoRequest): Promise<GenerationJob>;
  /** What makes a job resumable. */
  status(ctx: AdapterContext, job: GenerationJob): Promise<GenerationState>;
  download(ctx: AdapterContext, job: GenerationJob, toDir: string): Promise<Downloaded[]>;
}

// ─── The surface map ─────────────────────────────────────────────────────────

/** The `schema` value of the surface map. PLAN.md → Contracts → Surface map schema. */
export const SURFACE_MAP_SCHEMA = 'synabun.video-studio.surface-map';
/** The shape's version; a loader refuses a higher one. PLAN.md → Contracts → Surface map schema (`schemaVersion`). */
export const SURFACE_MAP_SCHEMA_VERSION = 1;
/** `YYYY.MM.DD-n`, recorded on every job and ledger line. PLAN.md → Contracts → Surface map schema (`mapVersion`). */
export const MAP_VERSION_PATTERN = /^\d{4}\.\d{2}\.\d{2}-\d+$/;

/**
 * Text per locale (`pt`, `en`, … or `any`): an exact string, or `/regex/flags`. The adapter tries the page's own
 * locale first, then every other one. PLAN.md → Contracts → Surface map schema; map `conventions.text`.
 */
export type LocaleText = Record<string, string>;

/**
 * A named target: a bare CSS selector, or a selector with text to match in the page (found by `evaluate`, marked with
 * `data-vs`, then clicked by that attribute). PLAN.md → Contracts → Surface map schema; Adapter interface (state machine).
 */
export type MapTarget =
  | string
  | {
      selector?: string;
      label?: LocaleText;
      text?: LocaleText;
      labelStartsWith?: LocaleText;
      [extra: string]: unknown;
    };

/** A `neverClick` entry: a selector, or a text to refuse. PLAN.md → Contracts → Surface map schema (`neverClick`). */
export type NeverClickEntry = string | { selector?: string; text?: LocaleText };

/** A dialog an adapter may close, and with which button. PLAN.md → Contracts → Surface map schema (`dismissible`). */
export interface DismissibleDialog {
  name: string;
  match: { selector: string; text: LocaleText };
  button: LocaleText;
  why: string;
}

/** A dialog that answers `ONBOARDING_REQUIRED` (D16). PLAN.md → Contracts → Surface map schema (`ownerConsent`). */
export interface OwnerConsentDialog {
  name: string;
  match: { selector: string; text: LocaleText };
  note?: string;
}

/** One model a surface offers; names and costs are data (D10). PLAN.md → Contracts → Surface map schema (`models.options[]`). */
export interface ModelOption {
  label: string;
  lengths?: string | number[];
  resolution?: string[];
  firstFrame?: boolean | string;
  lastFrame?: boolean | string;
  ingredients?: boolean | string;
  extend?: boolean;
  credits?: Record<string, number>;
  perDay?: Record<string, number | string>;
  retiring?: string;
  documented?: boolean;
}

/**
 * One surface's entry. The named sections (`entry`, `composer`, `mode`, `models`, `aspect`, `results`, `references`,
 * `submit`, `result`, `download`, `quota`, …) hold targets and flows; their inner shape is the surface's own, so
 * only the fields every slice relies on are typed here. A section may name `inherits: "<surface>.<section>"`.
 * PLAN.md → Contracts → Surface map schema.
 */
export interface SurfaceMapEntry {
  kind: SurfaceKind;
  media?: Media;
  status: SurfaceStatus;
  /** Another surface's id whose entry this one starts from. */
  inherits?: string;
  capabilities: Capabilities;
  verified?: string[];
  documented?: string[];
  unverified?: string[];
  entry?: { url: string; hosts?: string[]; signedOutHosts?: string[]; [extra: string]: unknown };
  models?: { picker?: string | null; options?: ModelOption[]; preferred?: string[]; [extra: string]: unknown };
  submit?: { needsVisible?: boolean; needsTrustedInput?: boolean; inherits?: string; [extra: string]: unknown };
  quota?: { unit?: Quota['unit']; inherits?: string; [extra: string]: unknown };
  dismissible?: DismissibleDialog[];
  ownerConsent?: OwnerConsentDialog[];
  neverClick?: NeverClickEntry[];
  probe?: { required?: string[]; [extra: string]: unknown };
  implemented?: Record<string, boolean>;
  note?: string;
  [section: string]: unknown;
}

/** The whole map. PLAN.md → Contracts → Surface map schema. */
export interface SurfaceMap {
  $comment?: string;
  schema: typeof SURFACE_MAP_SCHEMA;
  schemaVersion: number;
  mapVersion: string;
  checkedAt: string;
  checkedWith?: { browser: string; browserApp?: string; locale: string; runs?: string[] };
  conventions?: Record<string, string>;
  probeCodes: SurfaceCode[];
  fallbackOrder: { image: string[]; video: string[]; note?: string };
  surfaces: Record<string, SurfaceMapEntry>;
}

// ─── The manifest (`project.json`) ───────────────────────────────────────────

/** The `schema` value of a manifest. PLAN.md → Contracts → Manifest schema. */
export const PROJECT_SCHEMA = 'synabun.video-studio.project';
/** PLAN.md → Contracts → Manifest schema (`schemaVersion`). */
export const PROJECT_SCHEMA_VERSION = 2;

/** PLAN.md → P4 (the three modes); D12, D21. */
export type Mode = 'manual' | 'assisted' | 'auto';
/** The default mode (D12). */
export const DEFAULT_MODE: Mode = 'assisted';

/**
 * Budget per project. D23: two Gemini quota windows and 200 Flow credits, raisable by the owner at the storyboard gate.
 * PLAN.md → Contracts → Manifest schema (`settings.budget`); The planner, step 7.
 */
export interface Budget {
  maxPercentOfWindow: number;
  maxWindows: number;
  maxCredits: number;
  maxAttemptsPerClip: number;
  maxFixAttemptsPerShot?: number;
}

/** D23's defaults. PLAN.md → Decision log D23. */
export const DEFAULT_BUDGET_MAX_WINDOWS = 2;
/** D23's defaults. PLAN.md → Decision log D23. */
export const DEFAULT_BUDGET_MAX_CREDITS = 200;
/** PLAN.md → The planner, step 6 (`maxAttemptsPerClip`). */
export const DEFAULT_MAX_ATTEMPTS_PER_CLIP = 3;
export const DEFAULT_MAX_FIX_ATTEMPTS_PER_SHOT = 2;
/** PLAN.md → Contracts → Manifest schema. */
export const DEFAULT_BUDGET: Readonly<Budget> = Object.freeze({
  maxPercentOfWindow: 100,
  maxWindows: DEFAULT_BUDGET_MAX_WINDOWS,
  maxCredits: DEFAULT_BUDGET_MAX_CREDITS,
  maxAttemptsPerClip: DEFAULT_MAX_ATTEMPTS_PER_CLIP,
});

/** Where a project's folder is. PLAN.md → Architecture → Where a project lives. */
export type ProjectHome = { kind: 'project'; projectPath: string } | { kind: 'data-home' };

/** PLAN.md → Contracts → Manifest schema (`brief`); transcript rows 2 and 4. */
export interface Brief {
  text: string;
  concept?: string;
  whyItWorks?: string;
  audience?: string;
  mustInclude?: string[];
  avoid?: string[];
}

/** PLAN.md → Contracts → Manifest schema (`settings`). */
export interface ProjectSettings {
  mode: Mode;
  /** D1: 16:9 by default. */
  aspect: string;
  fps: number;
  targetSeconds: number;
  final: { width: number; height: number };
  proxy: { width: number; height: number };
  shotSeconds: { min: number; max: number };
  budget: Budget;
  /** Ordered surfaces per stage, seeded from the map's `fallbackOrder`. */
  surfaces: { image: string[]; video: string[] };
  mapVersion: string;
  /**
   * Who may answer a gate. `owner`: only the owner's page or WhatsApp; a relayed answer is refused (dispatched runs).
   * PLAN.md → P4 → Enforcement. Absent means `any`.
   */
  gateSource?: 'owner' | 'any';
}

/** The manifest's settings defaults (everything but `surfaces` and `mapVersion`, which come from the map). PLAN.md → Contracts → Manifest schema. */
export const DEFAULT_SETTINGS: Readonly<Omit<ProjectSettings, 'surfaces' | 'mapVersion' | 'budget'>> = Object.freeze({
  mode: DEFAULT_MODE,
  aspect: '16:9',
  fps: 24,
  targetSeconds: 90,
  final: { width: 1920, height: 1080 },
  proxy: { width: 960, height: 540 },
  shotSeconds: { min: 1.5, max: 3.0 },
});

/** A recurring character or object with its own image. PLAN.md → Contracts → Manifest schema (`styleBible.references`); transcript row 13. */
export interface StyleReference {
  id: string;
  role: 'character' | 'object' | 'style';
  name: string;
  description: string;
  candidates?: AssetId[];
  assetId?: AssetId | null;
}

/** PLAN.md → Contracts → Manifest schema (`styleBible`); P5 → Style guide. */
export interface StyleBible {
  /** Look, lighting, palette, lens: every prompt starts from it. */
  styleText: string;
  /** Scene 1's approved frame: THE style anchor, attached first to every later frame (transcript rows 8, 11, 12). */
  anchorAssetId?: AssetId | null;
  references: StyleReference[];
  styleGuide?: { projectPath: string; font?: string; colors?: Record<string, string>; revision?: number } | null;
}

/** EDIT-FLOW-PLAN §3.3. Migration preserves the legacy font and colours. */
export interface StyleGuideSnapshot {
  projectPath: string;
  revision: number;
  takenAt: string;
  font?: string;
  fonts: Record<string, never>;
  colors: Record<string, string>;
  theme: 'light' | 'dark';
  logos: never[];
}

/** The arc of a storyboard. PLAN.md → Transcript → plan mapping, row 7; P5 `storyboard.md`. */
export const SCENE_KINDS = ['establishing', 'close-up-front', 'close-up-behind', 'product', 'action', 'reveal', 'other'] as const;
/** PLAN.md → Contracts → Manifest schema (`scenes[].kind`). */
export type SceneKind = (typeof SCENE_KINDS)[number];

/** A coverage still of a scene. PLAN.md → Contracts → Manifest schema (`scenes[].coverage`). */
export interface Coverage {
  id: string;
  prompt: string;
  assetId?: AssetId | null;
}

/** PLAN.md → Contracts → Manifest schema (`scenes[]`). Exactly one motion prompt per scene (transcript row 16). */
export interface Scene {
  id: string;
  title: string;
  description: string;
  kind: SceneKind;
  /** `styleBible.references[].id`s that appear in this scene. */
  references: string[];
  framePrompt: string;
  motionPrompt: string | null;
  /** Relative share of the beats (PLAN.md → The planner, step 3). Absent means 1. */
  weight?: number;
  candidates: AssetId[];
  frameAssetId?: AssetId | null;
  /** Gets a generated clip. */
  hero: boolean;
  coverage: Coverage[];
}

/** A window of a clip, in seconds of the clip. PLAN.md → Contracts → Manifest schema (`clips[].segments`); P2 `segments.ts`. */
export interface Segment {
  id: string;
  in: number;
  out: number;
  score?: number;
  reason?: string;
  approved?: boolean;
}

/** PLAN.md → Contracts → Manifest schema (`clips[]`). Every attempt is a new asset. */
export interface Clip {
  id: string;
  sceneId: string;
  attempts: AssetId[];
  segmentsByAttempt?: Record<AssetId, Segment[]>;
  assetId?: AssetId | null;
  segments: Segment[];
}

/** Motion-still presets. PLAN.md → P2 (`edit/motion.ts`). */
export const MOTION_PRESETS = ['push-in', 'pull-out', 'pan-left', 'pan-right', 'tilt-up', 'tilt-down', 'hold'] as const;
/** PLAN.md → P2 (`edit/motion.ts`). */
export type MotionPreset = (typeof MOTION_PRESETS)[number];

/** How a still moves. PLAN.md → Contracts → Manifest schema (`shots[].source.motion`). */
export interface StillMotion {
  preset: MotionPreset;
  /** 0.08 is 8 %. */
  amount: number;
  crop: 'wide' | 'punched-in';
}

/** What a shot shows. PLAN.md → Contracts → Manifest schema (`shots[].source`). */
export type ShotSource =
  | { kind: 'segment'; clipId: string; segmentId: string; assetId?: AssetId }
  | { kind: 'still'; assetId: AssetId; motion?: StillMotion };

/** PLAN.md → Contracts → Manifest schema (`shots[].status`). `fallback`: the still stands in until the segment is approved (P4 clips gate). */
export type ShotStatus = 'planned' | 'ready' | 'fallback' | 'missing';

/** A shot: a whole number of beats. PLAN.md → Contracts → Manifest schema (`shots[]`); The planner, step 2. */
export interface Shot {
  id: string;
  sceneId: string;
  beats: number;
  startBeat: number;
  source: ShotSource;
  fallback?: { kind: 'still'; assetId: AssetId; motion?: StillMotion } | null;
  status: ShotStatus;
}

/** PLAN.md → Contracts → Manifest schema (`assets.*.kind`). */
export type AssetKind = 'image' | 'video' | 'audio';

/** Where an asset came from. PLAN.md → Contracts → Manifest schema (`assets.*.origin`). */
export type AssetOrigin =
  | {
      type: 'generated';
      surface: string;
      jobId: JobId;
      locator: GenerationLocator;
      prompt: string;
      references: AssetId[];
      modelReported: string | null;
      method: DownloadMethod;
    }
  | {
      /** The owner's file: the music track (D20), a narration (D19), an imported frame or clip. */
      type: 'imported';
      originalName?: string;
      importedBy?: 'owner' | 'agent';
    };

/**
 * An original exactly as downloaded or imported, never rewritten; keyed by content hash.
 * PLAN.md → Contracts → Manifest schema (`assets`); Atomic / Idempotent.
 */
export interface Asset {
  kind: AssetKind;
  /** Relative to the project folder: `assets/<assetId>.<ext>`. */
  file: string;
  bytes: number;
  sha256: string;
  contentType?: string;
  width?: number;
  height?: number;
  durationSeconds?: number;
  origin: AssetOrigin;
  provenance?: { c2pa?: boolean; visibleWatermark?: boolean };
  createdAt: string;
}

/** PLAN.md → Contracts → Manifest schema (`audio`); D19 (narration slot), D20 (owner's music). */
export interface ProjectAudio {
  musicAssetId?: AssetId | null;
  /** Path of the beat map relative to the work folder (`beat/<assetId>.json`). */
  beatMap?: string | null;
  bpm?: number | null;
  gridOffset?: number;
  confidence?: number;
  /** D13 / D19: an audio file; nothing synthesises speech. */
  narrationAssetId?: AssetId | null;
  /** `mute` by default; `under` mixes the clips' own sound at -12 dB under the music. */
  clipAudio: 'mute' | 'under';
}

/** PLAN.md → P2 (`edit/overlays.ts`). */
export type OverlayStyle = 'title' | 'lower-third' | 'caption' | 'end-card';
/** PLAN.md → Contracts → Manifest schema (`overlays[].position`). */
export type OverlayPosition = 'center' | 'top' | 'bottom' | 'lower-third';

/** PLAN.md → Contracts → Manifest schema (`overlays[]`). */
export interface Overlay {
  kind?: 'text';
  id: string;
  text: string;
  style: OverlayStyle;
  startBeat: number;
  beats: number;
  position: OverlayPosition;
}

/** PLAN.md → Contracts → Manifest schema (`endCard`); transcript row 27. */
export interface EndCard {
  text: string;
  beats: number;
  fadeToBlack: boolean;
}

/** The planner's give-up ladder, in order. PLAN.md → The planner, step 7. */
export const GIVE_UP_STEPS = ['fewer-frame-candidates', 'fewer-heroes', 'more-windows', 'stop'] as const;
/** PLAN.md → The planner, step 7. */
export type GiveUpStep = (typeof GIVE_UP_STEPS)[number];

/** A surface the plan did not use, with its code. PLAN.md → Contracts → Adapter interface → Stage choice and fallback. */
export interface SkippedSurface {
  surface: string;
  stage?: Stage;
  /** A surface code from its probe, or `BUDGET_DOES_NOT_FIT` when its quota cannot hold the plan. */
  code: VideoStudioCode;
  reason?: string;
}

/** The planner's cost for one surface. `unknown` when a unit cost is not attributed yet. PLAN.md → The planner, step 6. */
export interface SurfaceCost {
  surface: string;
  unit: Quota['unit'];
  images?: number;
  clipAttempts?: number;
  /** The expected spend in the surface's unit; null when unknown. */
  expected: number | null;
  /** The bound shown when the cost is unknown (the measured upper bound). */
  upperBound?: number | null;
  /** What is left before the plan. */
  left?: number | null;
  windows?: number;
  source: CostSource;
}

/** One step the planner gave up, with what it changed. PLAN.md → The planner, step 7. */
export interface GaveUp {
  step: GiveUpStep;
  detail: string;
}

/** The planner's summary stored on the manifest. PLAN.md → Contracts → Manifest schema (`plan`); The planner. */
export interface PlanSummary {
  computedAt: string;
  shots: number;
  heroes: number;
  images: number;
  clipAttempts: number;
  windows: number;
  cost: Record<string, SurfaceCost>;
  skippedSurfaces: SkippedSurface[];
  gaveUp: GaveUp[];
  /** True when no video surface is usable: stills only (step 9). */
  stillsOnly?: boolean;
}

/** A model's scores for one candidate (assisted / auto). PLAN.md → Contracts → Manifest schema (`reviews[]`); P4. */
export interface Review {
  at: string;
  by: 'model' | 'owner';
  model?: string;
  subject: string;
  candidate: string;
  scores: { style?: number; continuity?: number; brief?: number };
  reason: string;
  pick: boolean;
}

/** The four gates. PLAN.md → P4. */
export const GATE_IDS = ['storyboard', 'frames', 'clips', 'cut'] as const;
/** PLAN.md → P4. */
export type GateId = (typeof GATE_IDS)[number];

/** PLAN.md → P4. `another-round`: new candidates for the rows named. */
export type GateState = 'open' | 'approved' | 'another-round';

/**
 * Who decided. `owner-page` and `whatsapp` are the owner; `agent-relayed` is bookkeeping, not a lock; `auto-mode` is
 * a model's pick standing in `auto` (never for `storyboard`, D21). PLAN.md → P4 → Enforcement.
 */
export type GateDecidedBy = 'owner-page' | 'whatsapp' | 'agent-relayed' | 'auto-mode';

/** PLAN.md → Contracts → Manifest schema (`gates[]`); P4. */
export interface Gate {
  id: GateId;
  state: GateState;
  sheetId?: string | null;
  filmstrips?: Record<string, string>;
  /** Only these rows get fresh candidates. Other rows retain their decisions. */
  round?: {
    rows: string[];
    pending?: string[];
    attempts?: Record<string, number>;
    previous: Record<string, string[]>;
    kept: Record<string, string>;
  };
  openedAt?: string;
  decidedAt?: string | null;
  decidedBy?: GateDecidedBy | null;
  answer?: {
    answers?: Record<string, string>;
    notes?: Record<string, string>;
    rows?: string[];
    mode?: Mode;
    budget?: Partial<Budget>;
    edlRevision?: number;
    proxyId?: string;
    [legacyField: string]: unknown;
  } | null;
}

/** PLAN.md → P2 (proxy then final); PLAN.md → Contracts → Manifest schema (`renders[]`). */
export interface Render {
  id: string;
  kind: 'proxy' | 'final';
  /** `renders/proxy-<n>.mp4`, `renders/final-<n>.mp4`. */
  file: string;
  edlRevision: number;
  /** Render inputs outside the EDL, such as the selected clip windows and audio mix. */
  inputKey?: string;
  seconds: number;
  size?: '1080p' | '4k' | 'proxy';
  /** Shots rendered above their source's size (4K is honest). */
  upscaled?: Array<{ shotId: string; factor: number }>;
  createdAt: string;
}

/** The manifest, `project.json`. PLAN.md → Contracts → Manifest schema. */
interface ProjectFields {
  schema: typeof PROJECT_SCHEMA;
  id: ProjectId;
  revision: number;
  title: string;
  createdAt: string;
  updatedAt: string;
  home: ProjectHome;
  brief: Brief;
  settings: ProjectSettings;
  styleBible: StyleBible;
  scenes: Scene[];
  clips: Clip[];
  shots: Shot[];
  assets: Record<AssetId, Asset>;
  audio: ProjectAudio;
  overlays: Overlay[];
  endCard?: EndCard | null;
  plan?: PlanSummary | null;
  reviews: Review[];
  gates: Gate[];
  renders: Render[];
}

export interface VideoProjectV1 extends ProjectFields {
  schemaVersion: 1;
}

/** Libraries and mirror fields. E1 only accepts empty repair and fix libraries. */
export interface VideoProjectV2 extends ProjectFields {
  schemaVersion: typeof PROJECT_SCHEMA_VERSION;
  settings: ProjectSettings & { budget: Budget & { maxFixAttemptsPerShot: number } };
  styleBible: StyleBible & { styleGuide?: StyleGuideSnapshot | null };
  overlays: Array<Overlay & { kind: 'text' }>;
  repairs: never[];
  fixes: never[];
  versions: EditVersion[];
  editRevision?: number;
}
export type VideoProject = VideoProjectV1 | VideoProjectV2;

// ─── Jobs and the ledger ─────────────────────────────────────────────────────

/** PLAN.md → P1 / P3 (jobs by id); The planner, step 8 (`waiting-for-quota`); Contracts → Resumable (`interrupted`). */
export type JobState = 'queued' | 'running' | 'waiting-for-quota' | 'waiting-for-owner' | 'interrupted' | 'done' | 'failed' | 'blocked' | 'cancelled';

/** What a job does. Browser jobs run one per surface at a time; media jobs apart. PLAN.md → Architecture; P1 → Details. */
export type JobKind = 'image' | 'video' | 'render-proxy' | 'render-final' | 'audio-analyze' | 'segments-analyze' | 'sheet';

/**
 * The small record in `jobs/<jobId>.json`, so a restart can say "interrupted" and re-attach.
 * PLAN.md → Architecture → Where a project lives; Contracts → Idempotent / Resumable.
 */
export interface JobRecord {
  id: JobId;
  projectId: ProjectId;
  kind: JobKind;
  state: JobState;
  /** sha256 of surface, prompt, reference hashes, aspect, model, attempt number: the same request is the same job. */
  key?: string;
  surface?: string;
  subject?: string;
  attempt?: number;
  generation?: GenerationJob | null;
  assetIds?: AssetId[];
  error?: SurfaceError | StudioError | null;
  /** Each time the owner's window was brought forward (R6). */
  fronted?: number;
  log?: Array<{ at: string; step: string; detail?: string }>;
  createdAt: string;
  updatedAt: string;
}

/** PLAN.md → Contracts → Manifest schema (ledger line `outcome`). */
export type LedgerOutcome = 'ready' | 'blocked' | 'failed' | 'abandoned';

/** A meter reading around one attempt. PLAN.md → Contracts → Manifest schema (ledger line). */
export type LedgerReading = Pick<Quota, 'unit' | 'windows' | 'readAt'> | null;

/**
 * One line of the append-only `ledger.jsonl`: one per attempt that could cost something. `attributed` is false when
 * the meter moved more than this job explains or another job overlapped. PLAN.md → Contracts → Manifest schema.
 */
export interface LedgerLine {
  at: string;
  jobId: JobId;
  surface: string;
  kind: Media;
  subject: string;
  attempt: number;
  outcome: LedgerOutcome;
  quotaBefore: LedgerReading;
  quotaAfter: LedgerReading;
  /** e.g. `{ unit: 'percent', current: 16, weekly: 1 }`: the change per meter window id. */
  delta: { unit: Quota['unit']; [windowId: string]: number | string };
  attributed: boolean;
  mapVersion: string;
}

// ─── The planner ─────────────────────────────────────────────────────────────

/** The planner's fixed numbers; quota costs are the map's (D10). PLAN.md → The planner, steps 4-7. */
export const PLANNER_DEFAULTS = Object.freeze({
  refCandidates: 2,
  /** Where a prompt returns one image; four where it returns four. */
  frameCandidates: 2,
  minHeroes: 3,
  expectedAttemptsPerHero: 1.5,
  coverageMargin: 1.15,
  /** Points of a percent window held back. */
  percentReserve: 4,
  /** Untrusted seconds at a clip's ends. */
  untrustedHeadSeconds: 0.5,
  untrustedTailSeconds: 1.0,
  plannedSegmentsPerClip: 2,
  hopedSegmentsPerClip: 3,
  /** One still serves at most two shots that are not neighbours. */
  shotsPerStill: 2,
  minScenes: 8,
  minShotsPerScene: 2,
});

/** A beat map. `fixed-grid` when confidence is low or the owner set a BPM (D7). PLAN.md → P2 (`edit/beat-map.ts`). */
export interface BeatMap {
  source: 'analyzed' | 'fixed-grid';
  bpm: number;
  /** Seconds to the first beat. */
  offset: number;
  confidence: number;
  /** Beat times in seconds. */
  beats: number[];
  downbeats?: number[];
  sections?: Array<{ start: number; end: number; energy: number }>;
  durationSeconds?: number;
}

/** What the planner reads. Pure: no model, no I/O. PLAN.md → The planner. */
export interface PlannerInput {
  targetSeconds: number;
  fps: number;
  /** A beat map, or a BPM and offset for a fixed grid. */
  beatMap?: BeatMap | null;
  bpm?: number;
  offset?: number;
  scenes: Scene[];
  styleReferences: StyleReference[];
  settings: ProjectSettings;
  /** Per surface id. */
  probes: Record<string, ProbeResult>;
  quotas: Record<string, Quota | null>;
  /** The resolved map entries, for unit costs, `perPrompt` and `clipSeconds`. */
  surfaces: Record<string, SurfaceMapEntry>;
}

/** One planned shot, before an asset exists. PLAN.md → The planner, steps 2 and 5. */
export interface PlannedShot {
  id: string;
  sceneId: string;
  startBeat: number;
  beats: number;
  startFrame: number;
  frames: number;
  kind: 'segment' | 'still';
  /** For a still: wide or punched in, and its preset (neighbours never share one). */
  motion?: StillMotion;
  hasFallback: boolean;
}

/** What the planner returns; shown whole at the storyboard gate. PLAN.md → The planner. */
export interface PlannerOutput {
  totalBeats: number;
  totalFrames: number;
  beatSeconds: number;
  shots: PlannedShot[];
  heroSceneIds: string[];
  surfaces: { image: string | null; video: string | null };
  counts: { referenceImages: number; sceneFrames: number; coverageStills: number; clipAttemptsExpected: number; clipAttemptsCap: number };
  summary: PlanSummary;
  /** Set when the plan does not fit (`BUDGET_DOES_NOT_FIT`). */
  error?: StudioError | null;
}

// ─── The edit (EDL) ──────────────────────────────────────────────────────────

/** PLAN.md → P2 (`edit/edl.ts`: tracks video, overlay, music, narration). */
export type EdlTrackId = 'video' | 'overlay' | 'music' | 'narration' | 'caption';

/** Whole-shot trims in [-1, 1]. Zero is neutral. */
export interface ShotGrade {
  exposure?: number;
  contrast?: number;
  saturation?: number;
  warmth?: number;
}

export const FIX_RUNGS = ['edit', 'layer', 'repair', 'regenerate'] as const;
export type FixRung = (typeof FIX_RUNGS)[number];

export interface EdlChange {
  rung: FixRung | 'build' | 'restore';
  fixId?: string;
  shotIds: string[];
  summary: string;
  by: 'owner' | 'agent';
  from?: number;
}

export interface EditVersion {
  id: string;
  label: string;
  edlRevision: number;
  renderId?: string;
  approved?: { at: string; by: GateDecidedBy } | null;
  createdAt: string;
}

/** How a shot meets the next. PLAN.md → P2 → ffmpeg command shapes 4 and 5. */
export type EdlTransition = { kind: 'cut' } | { kind: 'fade' | 'fadeblack'; frames: number };

/** A picture event, in frames. PLAN.md → P2 (`edit/edl.ts`). */
export interface EdlVideoEvent {
  id: string;
  shotId: string;
  startFrame: number;
  frames: number;
  source: ShotSource;
  /** For a segment: the frame in the conformed clip where it starts. */
  sourceInFrame?: number;
  transitionOut?: EdlTransition;
  grade?: ShotGrade;
}

/** A text overlay event, in frames. PLAN.md → P2 (`edit/edl.ts`, `edit/overlays.ts`). */
export interface EdlOverlayEvent {
  kind?: 'text';
  id: string;
  overlayId: string;
  startFrame: number;
  frames: number;
  style: OverlayStyle;
  position: OverlayPosition;
  text: string;
}

/** An audio event, in frames. PLAN.md → P2 (`edit/edl.ts`); shape 9. */
export interface EdlAudioEvent {
  id: string;
  assetId: AssetId;
  startFrame: number;
  frames: number;
  sourceInSeconds?: number;
  gainDb?: number;
  fadeInSeconds?: number;
  fadeOutSeconds?: number;
}

/**
 * The edit: `edl.json`. Every cut on a beat, no gap, no overlap.
 * PLAN.md → Architecture → Where a project lives; P2 (`edit/edl.ts`).
 */
export interface Edl {
  schema: 'synabun.video-studio.edl';
  schemaVersion: 1 | 2;
  projectId: ProjectId;
  revision: number;
  parent?: number | null;
  change?: EdlChange;
  fps: number;
  width: number;
  height: number;
  totalFrames: number;
  beatMap: { bpm: number; offset: number; source: BeatMap['source'] };
  tracks: {
    video: EdlVideoEvent[];
    overlay: EdlOverlayEvent[];
    music: EdlAudioEvent[];
    narration: EdlAudioEvent[];
    caption?: never[];
  };
  endCard?: EndCard | null;
  createdAt: string;
}

export interface EdlV2 extends Edl {
  schemaVersion: 2;
  parent: number | null;
  tracks: Pick<Edl['tracks'], 'music' | 'narration'> & {
    video: Array<EdlVideoEvent & { source: ShotSource & { assetId: AssetId } }>;
    overlay: Array<EdlOverlayEvent & { kind: 'text' }>;
    caption: never[];
  };
}

// ─── Limits that cross slices ────────────────────────────────────────────────

/** Numbers more than one slice must agree on. PLAN.md sections named per field. */
export const VIDEO_STUDIO_LIMITS = Object.freeze({
  /** D5: a long-poll call waits at most this long. */
  maxJobWaitSeconds: 40,
  /** SURFACES.md → Downloads: bytes per evaluate round trip. */
  captureChunkBytes: 700_000,
  /** BrowserDriver.evaluate: characters back. */
  evaluateMaxChars: 1_000_000,
  evaluateTimeoutMs: 30_000,
  /** R11: a larger capture is refused. */
  captureMaxBytes: 200 * 1024 * 1024,
  /** P1 `browser/uploads.js`: per upload command. */
  uploadMaxFiles: 4,
  uploadMaxBytes: 50 * 1024 * 1024,
  /** P1 → Details → Pacing: between submissions on one surface. */
  pacingMinSeconds: 20,
  pacingJitterSeconds: 10,
  /** P1 → Details → Pacing: failures in a row that stop a surface's queue. */
  failuresInARow: 3,
  /** Legacy v1 store counts archived files only. */
  edlHistory: 20,
  /** P2 → Notes on the render. */
  ffmpegMaxInputs: 8,
  /** P2 → shape 10. */
  loudnessLufs: -14,
  truePeakDb: -1,
});

/** EDIT-FLOW-PLAN §6.1. Includes the current revision, plus older named or rendered revisions. */
export const VIDEO_STUDIO_LIMITS_V2 = Object.freeze({ ...VIDEO_STUDIO_LIMITS, edlHistory: 200 });
