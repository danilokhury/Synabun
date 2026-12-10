# Video Studio media API

Import the named exports from `./media/index.js` in the service. Build `mcp-server/dist` first. `VideoProject`, `AssetId`, `BeatMap`, `Edl`, `Segment` and `Render` are the shared Video Studio contracts.

| Export and arguments | Return |
| --- | --- |
| `mediaTools()` | `Promise<MediaTools>` |
| `requireMedia(tools, filters = [], encoders = [])` | `void` |
| `probeMedia(path, { tools?, signal? } = {})` | Promise of ffprobe JSON with `streams` and `format` |
| `measureLoudness(path, { tools?, signal? } = {})` | Promise of the loudnorm JSON object, including `input_i` (LUFS) and `input_tp` (dBTP) as strings |
| `analyzeMusic({ project, projectDir, assetId?, bpm?, offset?, fallbackBpm?, signal? })` | `Promise<BeatMap>` |
| `analyzeClip({ project, projectDir, clipId, bpm?, beats?, signal? })` | `Promise<Segment[]>` |
| `filmstripFrames(assetId, duration, segments = [], count = 8)` | `SheetFrame[]` |
| `makeSheet({ project, projectDir, rows, number?, signal? })` | `Promise<{ file, cells, width, height }>` |
| `renderProxy({ project, edl, beatMap, projectDir, workDir, number?, size?, signal?, onProgress? })` | `Promise<Render>` |
| `renderFinal({ project, edl, beatMap, projectDir, workDir, number?, size?, signal?, onProgress? })` | `Promise<Render>` |

**Paths and capabilities.** Supply the store's absolute project folder as `projectDir` and its per-project cache folder as `workDir`. The path-based probe and loudness calls take a file already confined by the caller. `MediaTools` contains `ffmpeg`, `ffprobe` and `identity` strings and `filters` and `encoders` sets of names. `requireMedia` takes arrays of required names. Missing programs raise `FFMPEG_MISSING`. Missing capabilities raise `FFMPEG_LACKS`. Both errors list the names in `missing`.

**Analysis and timeline.** Music defaults to `project.audio.musicAssetId`. Passing `bpm` selects a fixed grid. A low-confidence analysis uses `fallbackBpm`, default 100. The fixed grid's `offset` defaults to zero seconds. Clip analysis defaults to `project.audio.bpm ?? 100` and `max(1, round(2.25 * bpm / 60))` beats per window. Segment `in` and `out` are seconds in the original clip. The service persists the returned map and selected segments.

`buildEdl(project, beatMap)` in `dist/video-studio/edit/edl.js` puts `beatMap.offset` in the music event's `sourceInSeconds`, trimming the preroll once. EDL frame zero is the grid origin at the first tracked onset or chosen grid downbeat. A source beat at time `t` lands on `round((t - beatMap.offset) * edl.fps)`. The accent-derived `downbeats[]` can begin later. For example, with a 0.20 s offset and 24 fps, a source beat at 0.70 s lands on frame 12.

**Review sheets.** `rows` is `SheetFrame[][]` with `SheetFrame = { assetId, seconds?, segmentId? }`. Pass a filmstrip as one row. Its 1–64 samples are the midpoints of equal intervals over `duration` seconds. Each returned cell also has `label`, `x` and `y` in sheet pixels. The PNG path is project-relative, `sheets/sheet-<number-or-uuid>.png`.

**Render and approve.** Pass the complete map and stored EDL revision. Render dimensions follow `project.settings.aspect` (e.g. 16:9 → proxy 960×540, 1080p 1920×1080, 4k 3840×2160; 9:16 → proxy 540×960, 1080p 1080×1920, 4k 2160×3840; 1:1 → 540×540 / 1080×1080 / 2160×2160). Final `size` accepts `'1080p'` (default) or `'4k'`. `number` is an optional positive integer. `signal` is an `AbortSignal`. `onProgress({ stage, index, total, seconds?, cached? })` reports a zero-based graph step and either its output time or a cache hit. Append the returned `Render` to `project.renders`; it contains `id`, `kind`, project-relative `file`, `edlRevision`, `seconds`, `size`, `upscaled: [{ shotId, factor }]` and `createdAt`.

When the owner approves the cut, persist `gates[].id = 'cut'`, `state = 'approved'`, `decidedAt` and **either** `answer.edlRevision = proxy.edlRevision` **or** `answer.proxyId = proxy.id`. Every final requires a stored proxy whose `edlRevision === edl.revision`. When both answer fields exist, the revision takes precedence. With only `proxyId`, the proxy ID must match. For a legacy gate with neither field, both timestamps must parse and `gate.decidedAt >= proxy.createdAt` must hold for a matching-revision proxy. Failure raises `GATE_OPEN` with `gate: 'cut'`.
