import { sessionProjectItems } from './session-project-items.js';
import { t } from './i18n.js';
import { thinkToggleText } from './effort-i18n.js';
import { answerWorkerQuestion, syncWorkerQuestionQueue } from './worker-questions.js';
import { providerAuthSnapshot } from './ui-provider-auth.js';
import { mountProviderTerminalAuth, providerApiKeyRequest, startProviderTerminalLogin } from './ui-provider-terminal-auth.js';
import { accountName, accountSwitchPlan, accountText, tabAccountId, serverAccountId } from './account-view.js';
import { mountAccountMenu } from './account-menu.js';
import './account-i18n.js';
import { hostedSidepanelId, sidepanelHost } from './ui-sidepanel-runtime.js';
// ═══════════════════════════════════════════
// SynaBun — Claude Code Panel (Main Area)
// Stream-JSON renderer embedded in the Neural Interface viewport
// ═══════════════════════════════════════════

import { storage } from './storage.js';
import { fetchBlobNamespace, putBlob, deleteBlob, flushBlobs } from './blob-store.js';
import { state, emit, on } from './state.js';
import { forgetGreeting, mountGreeting } from './greeting/greeting-card.js';
import { fetchClaudeSessions, fetchBrowserSessions, searchSessions } from './api.js';
import { createFrameRenderer } from './utils.js';
import { refreshPageSession } from './page-session.js';
import { notify, NOTIF_TYPE } from './ui-notifications.js';
import { registerSidepanel, setSidepanelVisible, syncSidepanelLayout, focusSidepanel, openAnotherSidepanelSession, isHostedSessionFocused } from './ui-sidepanel-windows.js';
import { mountCliBanner } from './ui-cli-banner.js';
import { nativeLoopWindowId } from './ui-native-window-id.js';
import { createStickyScrollController } from './ui-scroll-follow.js';
import { createDomChangeFlag } from './dom-change-flag.js';
import { isFarRowStyleRecord, watchTranscriptRows } from './transcript-rows.js';
import { requestGeneratedSessionTitle } from './session-title.js';
import { wireFileLinks } from './ui-file-links.js';
import { decorateCodeBlocks, installCodeCopy } from './ui-code-copy.js';
import { decorateOutput, installOutput } from './ui-output.js';
import { WORKER_END_CLASS, buildWorkerEndCard, endWorkerRunOnClose, forgetWorkerEnd, leaveWorkerTab, trackWorkerEnd, updateWorkerEndBusy } from './ui-worker-end.js';
import { isDispatchedRun, isEndOfRunAbort, workerEndView } from './worker-end.js';
import { runAwaitsAnswer, runTurnLive } from './sidepanel-session-status.js';
// ── cp/ feature modules (SDK-engine CLI parity: diffs, agents, bash, perms, statusline) ──
import { setCpCtx } from './cp/cp-ctx.js';
import { buildDiffCard, buildDiffPreviewEl, finalizeDiffCard } from './cp/cp-diff.js';
import { buildBashCard, updateBashResult, handleBgToolUse, handleBgToolResult, renderBgTray, reconcileBgTasks } from './cp/cp-bash.js';
import { decorateToolCard, applyStructuredResult, appendResultText, buildHistoryAskCard, buildHistoryPlanCard, fillHistoryCard, settleReplayedCards, planCardSummaryHtml } from './cp/cp-tool-cards.js';
import { buildAgentCard, ensureAgentScope, noteAgentActivity, updateAgentTodoBadge, finalizeAgentCard, markAgentBackground } from './cp/cp-agents.js';
import { renderPermissionCard, renderPlanApprovalCard, renderElicitationCard, decorateAskCard, askAnnotations, markAskAnswered, PERMISSION_MODES, MODE_LABELS } from './cp/cp-permissions.js';
import { normalizeSession, changedStartSettings, sessionFlags, sessionRows, fastModeSupported, fastModeReason, mergeSessionModels, parseMcpServerLines, formatMcpServerLines, thinkingAlwaysOn, thinkToggleView, thinkWireEffort, sessionWireSettings, THINKING_ALWAYS_ON_NOTE } from './cp/cp-session-model.js';
import { renderSessionSettingsCard } from './cp/cp-session-settings.js';
import { describeOrigin, reconcileTasks, adoptLiveTasks, describeHistorySystemRow, workEndedByRestart, isTaskRunning, endRunningTasks, backgroundWaitLine } from './cp/cp-tasks-model.js';
import { renderTasksCard } from './cp/cp-tasks.js';
import { attachClaudeBgTasks, settleClaudeBgStop, historyNoticeCards, markClaudeStaleCards, wireNoticeCardClicks } from './cp/cp-bg-tasks.js';
import { paintBgBadge } from './bg-tasks/bg-tasks-view.js';
import { sessionListLabel, collectTags, tagSession as tagClaudeSession, sessionActionsAvailable, sessionOpsSupported, labelledSessionIds, mergeSessionSearch, writeSessionTitle, forkSession as forkClaudeSession, deleteSession as deleteClaudeSession, fetchSubagentMessages, forkTitle, entryBefore, promptText, removeFrom, sessionRowParts, fillSelectOptions } from './cp/cp-sessions.js';
import { contextCard, usageCard, mcpRows, rewindPreviewText, rewindResultText } from './cp/cp-usage-model.js';
import { permissionModesFor, isDefaultableMode, autoModeSupported, grantedRuleLine, permissionRuleSections, hasSessionRules, MODE_HINTS, TOOL_POLICIES, toolPolicyId, bypassOffer, modeControl, BYPASS_MODE, pickMode, leavePlanMode, statedMode, modeStatement, planExitTarget, sessionReport, sessionEnteredPlan, statementSent, statementDropped, connectionOpened, sessionForgotten, controlFacts, savedMode, restoredMode, runEvent, isPermissionsCommand, reportReceived, modeTooltip, settingsDefaultMode, settingsModeNote } from './cp/cp-permission-model.js';
import { renderStatusline, setActivity, cpActivityVerb } from './cp/cp-statusline.js';
import { catalogModel, catalogContextWindow, mainLoopContextWindow, gaugeContextWindow, contextWindowSource } from './cp/cp-context-window.js';
import { mcpToolCounts } from './cp/cp-context-model.js';
import { initContextMenu, syncContextMenu, closeContextMenu } from './cp/cp-context-menu.js';
import { historyHasResultSupport, historyResultsNotice, snapshotWantsResults, fullResultFromHistory, HISTORY_NO_RESULTS_CLASS } from './cp/cp-tool-results.js';
import { CP_STYLES } from './cp/cp-styles.js';
import { TEMPORARY_CAPABILITY, keepsNothing, chooseTemporary, applyTemporary, temporaryRefusal, endTemporary, leaveTemporary, tabAfterTemporary, persistableTabs, temporaryBlocks, reattaches } from './cp/cp-temporary.js';
import { paintTemporary } from './cp/cp-temporary-view.js';
import { composerHoldsDraft, markAutoCloseKeep } from './tray-auto-close.js';
import { renderMarkdown } from './cp/cp-markdown.js';
import { synabunToolKey, synabunToolLabel, synabunToolSummary, synabunToolGroup } from './synabun-tools.js';
import { normalizeToolHeartbeat } from './tool-heartbeat.js';
import { sanitizeStoredHtml } from './assistant/asst-sanitize.js';
import { escapeHtml, classToken } from './cp/cp-markdown.js';
import { rehydrateStoredTranscript } from './cp/cp-rehydrate.js';
import { compactHolds, compactQueue, isCompactCommand, newConversation, nextQueued, ownsQueued, queuedRefusal, restoredQueue, QUEUED_REFUSAL_LINES } from './cp/cp-compose.js';
import { scrubSavedTab, historyProjectOf, shownUuids, shownTail, snapshotVerdict, withStartConfig, historyOutcome, transcriptOwner, historyNotFoundText, splitHistoryTail, replayTodosFromMessages, markHistoryRows, earlierHistoryRows, HISTORY_ROW as HISTORY_ROW_KEY, liveRows, queueHistoryLoad, historyGate, renderHistoryRowsInto, holdPendingResult, takePendingResult } from './cp/cp-restore.js';
import { hasCapability, slashCommandRoute, bypassesPromptBuffer, idleEndsTurn, describeResult, describeTurnFooter, localCommandOutput, splitAssistantBlocks, normalizeSlashCommands, matchSlashCommands, listSlashCommands, slashMenuMaxHeight, splitCommandsByCapability, readInit, statusRows } from './cp/cp-events.js';
import {
  renderSdkEvent, noteUnhandledEvent, applyEngineHello, renderCompactBoundary, markDeniedFromResult, endTurnRows,
  renderLocalCommandResult, renderAssistantExtras, annotateAssistantRow, noteToolInputStart, noteToolInputDelta, appendTurnFooter,
} from './cp/cp-event-rows.js';

const CLAUDE_ICON = '<svg fill="currentColor" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg"><path d="M4.709 15.955l4.72-2.647.08-.23-.08-.128H9.2l-.79-.048-2.698-.073-2.339-.097-2.266-.122-.571-.121L0 11.784l.055-.352.48-.321.686.06 1.52.103 2.278.158 1.652.097 2.449.255h.389l.055-.157-.134-.098-.103-.097-2.358-1.596-2.552-1.688-1.336-.972-.724-.491-.364-.462-.158-1.008.656-.722.881.06.225.061.893.686 1.908 1.476 2.491 1.833.365.304.145-.103.019-.073-.164-.274-1.355-2.446-1.446-2.49-.644-1.032-.17-.619a2.97 2.97 0 01-.104-.729L6.283.134 6.696 0l.996.134.42.364.62 1.414 1.002 2.229 1.555 3.03.456.898.243.832.091.255h.158V9.01l.128-1.706.237-2.095.23-2.695.08-.76.376-.91.747-.492.584.28.48.685-.067.444-.286 1.851-.559 2.903-.364 1.942h.212l.243-.242.985-1.306 1.652-2.064.73-.82.85-.904.547-.431h1.033l.76 1.129-.34 1.166-1.064 1.347-.881 1.142-1.264 1.7-.79 1.36.073.11.188-.02 2.856-.606 1.543-.28 1.841-.315.833.388.091.395-.328.807-1.969.486-2.309.462-3.439.813-.042.03.049.061 1.549.146.662.036h1.622l3.02.225.79.522.474.638-.079.485-1.215.62-1.64-.389-3.829-.91-1.312-.329h-.182v.11l1.093 1.068 2.006 1.81 2.509 2.33.127.578-.322.455-.34-.049-2.205-1.657-.851-.747-1.926-1.62h-.128v.17l.444.649 2.345 3.521.122 1.08-.17.353-.608.213-.668-.122-1.374-1.925-1.415-2.167-1.143-1.943-.14.08-.674 7.254-.316.37-.729.28-.607-.461-.322-.747.322-1.476.389-1.924.315-1.53.286-1.9.17-.632-.012-.042-.14.018-1.434 1.967-2.18 2.945-1.726 1.845-.414.164-.717-.37.067-.662.401-.589 2.388-3.036 1.44-1.882.93-1.086-.006-.158h-.055L4.132 18.56l-1.13.146-.487-.456.061-.746.231-.243 1.908-1.312-.006.006z"/></svg>';

// ── Tool SVG icons (16x16 viewBox, stroke-based) ──
const TOOL_ICONS = {
  Read: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M4 1.5h8.5v13H4a1.5 1.5 0 01-1.5-1.5V3A1.5 1.5 0 014 1.5z"/><path d="M5.5 5h5M5.5 7.5h3"/></svg>',
  Edit: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M9.5 2.5l4 4L5 15H1v-4z"/><path d="M8 4l4 4"/></svg>',
  Write: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M9 1.5H4A1.5 1.5 0 002.5 3v10A1.5 1.5 0 004 14.5h8a1.5 1.5 0 001.5-1.5V6z"/><path d="M9 1.5V6h4.5"/></svg>',
  Bash: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="1.5" y="2" width="13" height="12" rx="2"/><path d="M4.5 6l2.5 2-2.5 2M8.5 10h3"/></svg>',
  Glob: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M2 3.5h4l1.5 1.5H14v8.5H2z"/><circle cx="9" cy="9" r="2.5"/><path d="M11 11l2 2"/></svg>',
  Grep: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="7" cy="7" r="4.5"/><path d="M10.5 10.5L14 14"/><path d="M5 7h4"/></svg>',
  Agent: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M8 1l2 3.5H6L8 1z"/><circle cx="8" cy="9" r="3.5"/><path d="M6 8.5l1.5 1.5L10 7.5"/></svg>',
  WebSearch: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="8" r="6"/><ellipse cx="8" cy="8" rx="3" ry="6"/><path d="M2 8h12M2.5 5h11M2.5 11h11"/></svg>',
  WebFetch: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M8 2v9M5 8l3 3 3-3"/><path d="M2.5 12v1.5h11V12"/></svg>',
  TodoWrite: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M3 4l1.5 1.5L7 3M3 8.5l1.5 1.5L7 7.5M3 13l1.5 1.5L7 12"/><path d="M9 4.5h4.5M9 9h4.5M9 13.5h4.5"/></svg>',
  Skill: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M5 2l-3 12M11 2L8 14"/></svg>',
  NotebookEdit: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="1.5" width="10" height="13" rx="1.5"/><path d="M1 4h2M1 8h2M1 12h2M6 5h4M6 8h2"/></svg>',
};
const TOOL_ICON_DEFAULT = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="8" r="3"/><path d="M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.4 1.4M11.2 11.2l1.4 1.4M3.4 12.6l1.4-1.4M11.2 4.8l1.4-1.4"/></svg>';
const TOOL_ICON_MCP = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="5.5" cy="8" r="2.5"/><circle cx="10.5" cy="8" r="2.5"/><path d="M8 8h0"/></svg>';
const THINKING_ICON = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M5.5 14c0-1.5 1-2 1-3.5a2.5 2.5 0 115 0c0 1.5 1 2 1 3.5"/><path d="M6.5 14h4M7 15h3"/><path d="M8.5 6V4M5.3 7.2L3.8 5.7M11.7 7.2l1.5-1.5M4 10H2m12 0h-2"/></svg>';
const ICON_CHECK = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 8.5l3.5 3.5 6.5-7"/></svg>';
const ICON_X = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 4l8 8M12 4l-8 8"/></svg>';

// ── SynaBun MCP tool registry ──
// Which call is SynaBun's, and the name and summary of one this registry does not
// list, come from synabun-tools.js (every panel's): `mcp__SynaBun__x` in any letter
// case, a plugin's copy of the server, OpenCode's `SynaBun_x`. Every SynaBun tool
// gets the branded card; the registry only adds an icon and a summary of its own.
function isSynaBunTool(name) { return synabunToolKey(name) != null; }
function synaBunToolKey(name) { return synabunToolKey(name) || ''; }

const SB_ICON_RECALL = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M8 2C5.2 2 3 4.2 3 7c0 1.8 1 3.4 2.4 4.2V13h5.2v-1.8C12 10.4 13 8.8 13 7c0-2.8-2.2-5-5-5z"/><path d="M6 13.5h4M6.5 15h3"/><circle cx="11.5" cy="4" r="2.5"/><path d="M10.5 4h2M11.5 3v2"/></svg>';
const SB_ICON_REMEMBER = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M8 2C5.2 2 3 4.2 3 7c0 1.8 1 3.4 2.4 4.2V13h5.2v-1.8C12 10.4 13 8.8 13 7c0-2.8-2.2-5-5-5z"/><path d="M6 13.5h4M6.5 15h3"/><path d="M7 6.5h2M8 5.5v2"/></svg>';
const SB_ICON_REFLECT = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M8 2C5.2 2 3 4.2 3 7c0 1.8 1 3.4 2.4 4.2V13h5.2v-1.8C12 10.4 13 8.8 13 7c0-2.8-2.2-5-5-5z"/><path d="M6 13.5h4M6.5 15h3"/><path d="M6.5 6a2.5 2.5 0 013 0M9.5 8a2.5 2.5 0 01-3 0"/></svg>';
const SB_ICON_FORGET = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M8 2C5.2 2 3 4.2 3 7c0 1.8 1 3.4 2.4 4.2V13h5.2v-1.8C12 10.4 13 8.8 13 7c0-2.8-2.2-5-5-5z"/><path d="M6 13.5h4M6.5 15h3"/><path d="M6.5 6l3 3M9.5 6l-3 3"/></svg>';
const SB_ICON_RESTORE = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M8 2C5.2 2 3 4.2 3 7c0 1.8 1 3.4 2.4 4.2V13h5.2v-1.8C12 10.4 13 8.8 13 7c0-2.8-2.2-5-5-5z"/><path d="M6 13.5h4M6.5 15h3"/><path d="M6 7.5l2-2 2 2"/></svg>';
const SB_ICON_MEMORIES = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="2" width="10" height="4" rx="1"/><rect x="3" y="7" width="10" height="4" rx="1"/><path d="M5 13h6"/></svg>';
const SB_ICON_SYNC = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 8a5.5 5.5 0 019.2-4M13.5 8a5.5 5.5 0 01-9.2 4"/><path d="M11.5 2v2.5H14M4.5 14v-2.5H2"/></svg>';
const SB_ICON_CATEGORY = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M3 4h10M6 7.5h7M6 11h7M3 7.5h1M3 11h1"/></svg>';
const SB_ICON_BROWSER = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="8" r="6"/><path d="M2 8h12M8 2a10 10 0 013 6 10 10 0 01-3 6M8 2a10 10 0 00-3 6 10 10 0 003 6"/></svg>';
const SB_ICON_DISCORD = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M5.5 3C4 3.5 3 4.5 2.5 5.5c0 0-.5 2 0 4.5.8 1 2 1.8 3 2l.5-1.2M10.5 3c1.5.5 2.5 1.5 3 2.5 0 0 .5 2 0 4.5-.8 1-2 1.8-3 2l-.5-1.2"/><circle cx="6" cy="8.5" r="1"/><circle cx="10" cy="8.5" r="1"/></svg>';
const SB_ICON_VIDEO = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"><rect x="1.5" y="3" width="13" height="10" rx="1.5"/><path d="m6.5 5.5 4 2.5-4 2.5z"/></svg>';
const SB_ICON_WHITEBOARD = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="2" width="12" height="10" rx="1.5"/><path d="M5 14h6M8 12v2"/><path d="M5 6l2 2-2 2"/><path d="M8.5 10h3"/></svg>';
const SB_ICON_CARD = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="3" width="12" height="10" rx="1.5"/><path d="M2 6h12"/><circle cx="4.5" cy="4.5" r="0.5" fill="currentColor"/><circle cx="6.5" cy="4.5" r="0.5" fill="currentColor"/></svg>';
const SB_ICON_GIT = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="3.5" r="1.5"/><circle cx="5" cy="12.5" r="1.5"/><circle cx="11" cy="12.5" r="1.5"/><path d="M8 5v3M8 8c0 2-3 2.5-3 3M8 8c0 2 3 2.5 3 3"/></svg>';
const SB_ICON_LOOP = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M2 8c0-2 1.5-3.5 3.5-3.5s3 1.5 3 3.5-1.5 3.5-3.5 3.5"/><path d="M14 8c0 2-1.5 3.5-3.5 3.5S7.5 10 7.5 8 9 4.5 11 4.5"/></svg>';
const SB_ICON_TICTACTOE = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M5.5 2v12M10.5 2v12M2 5.5h12M2 10.5h12"/><path d="M3.5 3.5l1.5 1.5M5 3.5L3.5 5"/><circle cx="8" cy="8" r="1.2"/></svg>';

const SYNABUN_TOOLS = {
  recall:    { label: 'Recall',    group: 'memory', icon: SB_ICON_RECALL,    detailFn: i => (i.query || '').slice(0, 50) },
  remember:  { label: 'Remember',  group: 'memory', icon: SB_ICON_REMEMBER,  detailFn: i => ((i.category ? i.category + ': ' : '') + (i.content || '')).slice(0, 50) },
  reflect:   { label: 'Reflect',   group: 'memory', icon: SB_ICON_REFLECT,   detailFn: i => 'Update ' + (i.memory_id || i.id || '').slice(0, 8) },
  forget:    { label: 'Forget',    group: 'memory', icon: SB_ICON_FORGET,    detailFn: i => (i.memory_id || i.id || '').slice(0, 8) },
  restore:   { label: 'Restore',   group: 'memory', icon: SB_ICON_RESTORE,   detailFn: i => (i.memory_id || i.id || '').slice(0, 8) },
  memories:  { label: 'Memories',  group: 'memory', icon: SB_ICON_MEMORIES,  detailFn: i => i.action || '' },
  sync:      { label: 'Sync',      group: 'memory', icon: SB_ICON_SYNC,      detailFn: () => 'Check stale' },
  category:  { label: 'Category',  group: 'memory', icon: SB_ICON_CATEGORY,  detailFn: i => (i.action || '') + (i.name ? ': ' + i.name : '') },
  git:       { label: 'Git',       group: 'dev',    icon: SB_ICON_GIT,       detailFn: i => i.action || '' },
  loop:      { label: 'Loop',      group: 'system', icon: SB_ICON_LOOP,      detailFn: i => i.action || '' },
  tictactoe: { label: 'Tic-Tac-Toe', group: 'fun',  icon: SB_ICON_TICTACTOE, detailFn: i => i.action || '' },
};
// The icon of a SynaBun tool the registry does not list, by its group (the logo otherwise).
const SYNABUN_GROUP_ICONS = { video: SB_ICON_VIDEO, browser: SB_ICON_BROWSER, discord: SB_ICON_DISCORD, whiteboard: SB_ICON_WHITEBOARD, card: SB_ICON_CARD, memory: SB_ICON_MEMORIES };

/** The card of a SynaBun tool: { label, group, icon, detailFn }; null only for a call that is not SynaBun's. */
function getSynaBunMeta(name) {
  const raw = synabunToolKey(name);
  if (raw == null) return null;
  const key = raw.toLowerCase();
  if (Object.prototype.hasOwnProperty.call(SYNABUN_TOOLS, key)) return SYNABUN_TOOLS[key];
  const group = synabunToolGroup(key);
  return { label: synabunToolLabel(key), group, icon: SYNABUN_GROUP_ICONS[group] || SYNABUN_LOGO_ICON, detailFn: i => synabunToolSummary(key, i) };
}

function toolIconSvg(name) {
  if (Object.prototype.hasOwnProperty.call(TOOL_ICONS, name)) return TOOL_ICONS[name];
  if (isSynaBunTool(name)) {
    const meta = getSynaBunMeta(name);
    if (meta) return meta.icon;
  }
  if (name?.startsWith('mcp__')) return TOOL_ICON_MCP;
  return TOOL_ICON_DEFAULT;
}

const SYNABUN_LOGO_ICON = '<img src="logoHD.png" alt="" style="width:14px;height:14px;object-fit:contain;">';

let _panel = null;
let _visible = false;
let _totalCost = 0;
let _projects = [];
let _models = [];
let _modelsFetchedAt = 0;   // when _models last came from the server (see refreshModels)
let _modelsSource = '';     // 'cli' | 'cache' | 'fallback' — fallback is an unverified list
let _modelsRefresh = null;  // in-flight refreshModels() request
let _skillsCache = null;    // cached skills list for slash command hints

// Window-scoped persistence id. Duplicated tabs clone sessionStorage, so active
// native automation ownership can force this document onto a fresh id below.
let _windowId = hostedSidepanelId || sessionStorage.getItem('cp-window-id') || (() => { const id = crypto.randomUUID(); sessionStorage.setItem('cp-window-id', id); return id; })();

// ── Multi-session tab system ──
let _tabs = [];           // TabState[]
let _activeTabIdx = -1;
const MAX_TABS = 20;
function activeTab() { return _tabs[_activeTabIdx] || null; }

// ── Browser embed state ──
let _browserEmbed = null;   // { sessionId, ws, canvas, ctx, urlBar, container }
let _browserEmbedVisible = false;

// ── CLI status (claude binary detection): the banner controller, ui-cli-banner.js ──
let _cliBanner = null;

// Marked.js (lazy loaded)
let _marked = null;
(async () => {
  try {
    const m = await import('/vendor/marked/marked-14.1.4.esm.js').catch(() => null);
    if (m) {
      _marked = m.marked || m.default;
      if (_marked?.setOptions) _marked.setOptions({ breaks: true, gfm: true });
    }
  } catch {}
})();

// The one Markdown helper of this panel (cpCtx.md is the same function): marked's
// output goes through the allowlist sanitiser in cp/cp-markdown.js, because what
// a model, a command or a replayed transcript says is not trusted markup.
function md(text) {
  return renderMarkdown(text, { parse: _marked ? (t) => _marked.parse(t) : null });
}
// The one escaper of this panel (cpCtx.esc and escH() are the same function):
// escapeHtml in cp/cp-markdown.js, safe as element text and inside a quoted
// attribute. Every value interpolated into markup the panel builds goes through
// it; a value assigned to a DOM property (textContent, title, value) needs none.
function esc(s) { return escapeHtml(s); }

// Shared context for cp/ modules — function declarations hoist, so this is safe
// at module scope. panel() resolves lazily because _panel is assigned later.
setCpCtx({
  md: (t) => md(t),
  esc: (t) => esc(t),
  linkifyFilePaths: (el) => linkifyFilePaths(el),
  addCopyButtons: (el) => addCopyButtons(el),
  scrollEnd: () => scrollEnd(),
  activeTab: () => activeTab(),
  saveTabs: () => saveTabs(),
  appendStatus: (tab, text) => appendStatus(tab, text),
  appendWarn: (tab, text) => appendWarn(tab, text),
  appendError: (tab, text) => appendError(tab, text),
  appendInfoCard: (tab, card) => appendInfoCard(tab, card),
  buildTool: (block, tab) => buildTool(block, tab),
  updateToolResult: (tab, ev) => updateToolResult(tab, ev),
  compactStarted: (tab) => _compactStarted(tab),
  compactEnded: (tab) => { tab.compacting = false; if (tab === activeTab()) _setCompactingUI(false); },
  applyPermissionMode: (tab, mode, modeSeq, ev) => _syncPermissionModeFromCli(tab, mode, modeSeq, ev),
  setSlashCommands: (tab, commands) => _setSlashCommands(tab, commands),
  resetUsage: (tab) => { tab.usage = { inputTokens: 0, outputTokens: 0, cacheRead: 0, cacheWrite: 0 }; if (tab === activeTab()) renderGauge(tab); },
  renderTodoWidget: (tab) => renderTodoWidget(tab),
  recordRealHook: (tab, entry) => _recordRealHook(tab, entry),
  openTasks: (tab) => _openTasks(tab),
  contextMenuData: (tab, opts) => _contextMenuData(tab, opts),
  contextMenuAction: (tab, action) => _contextMenuAction(tab, action),
  showSuggestion: (tab, text) => { tab.suggestion = text; if (tab === activeTab()) _renderSuggestion(tab); },
  sessionStateChanged: (tab, state) => _onSessionState(tab, state),
  sessionInfoChanged: (tab) => {
    // The session's own model list: models the picker did not know are added,
    // and the capability flags (Auto mode, fast mode) come from the session.
    _mergeSessionModelList(tab.sessionInfo?.models);
    if (tab === activeTab()) populateModeDropdown(_panel?.querySelector('#cp-mode'), tab);
  },
  prefillInput: (text) => { const $input = _panel?.querySelector('#cp-input'); if ($input) { $input.value = text; autoResize(); $input.focus(); } },
  recordHookEvent: (tab, ev, detail) => recordHookEvent(tab, ev, detail),
  toolIconSvg: (name) => toolIconSvg(name),
  panel: () => _panel,
  emit,
});

const STOR = {
  session: 'synabun-claude-panel-session',
  project: 'synabun-claude-panel-project',
  model: 'synabun-claude-panel-model',
  tabs: `synabun-claude-panel-tabs-${_windowId}`,  // window-scoped
  tabsLegacy: 'synabun-claude-panel-tabs',          // old global key (migration)
  effort: 'synabun-claude-panel-effort',
  autoAccept: 'synabun-claude-panel-autoaccept',
  windowRegistry: 'synabun-claude-panel-windows',   // JSON map of windowId → lastSeen timestamp
  bootId: 'synabun-claude-panel-boot-id',           // server boot ID — detect restarts
  defaultModel: 'synabun-claude-panel-default-model', // user's preferred default model
  sessionSnapshots: 'synabun-claude-panel-session-snapshots', // global, per-sessionId rendered HTML cache
  permissionMode: 'synabun-claude-panel-permission-mode',     // default permission mode for new tabs (SDK engine)
  commands: 'synabun-claude-panel-commands',                  // cached server slash-command list {at, commands[]}
};

// ── Session HTML snapshot cache ──
// Global per-sessionId cache of rendered transcript HTML so resume on a fresh
// browser load mirrors the exact render that was produced during the live run.
// Falls back to upstream JSONL rebuild when no snapshot exists or it is stale.
const MAX_SESSION_SNAPSHOTS = 24;
const MAX_SESSION_SNAPSHOT_CHARS = 2_500_000;
// Snapshots live in the per-entry blob store (multi-MB maps used to ride the
// ui-state PATCH cycle — every save re-uploaded ALL snapshots). Hydration is
// async; readers that need it settled await _snapshotsReady, everyone else
// tolerates a transiently empty map (falls back to JSONL rebuild).
let _sessionSnapshots = {};
const _snapshotsReady = fetchBlobNamespace('claude-snapshots')
  .then((map) => {
    // Entries written before hydration finished win over the server copy.
    _sessionSnapshots = { ...map, ..._sessionSnapshots };
    // One-release legacy cleanup: drop the old whole-map storage key.
    try { if (storage.getItem(STOR.sessionSnapshots)) storage.removeItem(STOR.sessionSnapshots); } catch {}
  })
  .catch(() => {});

// Full ladder the CLI accepts. The levels a given model actually supports come
// from its `effortLevels` (see _effortLevelsForModel) — Haiku supports none.
const EFFORT_LEVELS = ['off', 'low', 'medium', 'high', 'xhigh', 'max'];
const EFFORT_LABELS = { off: 'Think', low: 'lo', medium: 'med', high: 'hi', xhigh: 'xhi', max: 'max' };
const EFFORT_TITLES = {
  off: 'Thinking off',
  low: 'Thinking: low',
  medium: 'Thinking: medium',
  high: 'Thinking: high',
  xhigh: 'Thinking: extra high',
  max: 'Thinking: max',
};
const PANEL_OWNER = 'claude-sidepanel';

// ── Built-in slash command registry (client-handled, Claude Code CLI parity) ──
// Each entry: { name, desc, kind, run(ctx) }. kind is purely informational.
// ctx = { tab, input, args, panel, appendStatus, appendInfoCard, autoResize, send }
const SLASH_COMMANDS = [
  { name: 'help', desc: 'Show available commands and keybinds', kind: 'info' },
  { name: 'clear', desc: 'Clear all messages (keeps session)', kind: 'action' },
  { name: 'compact', desc: 'Compress context — summarize and reload', kind: 'action' },
  { name: 'model', desc: 'Open the model picker', kind: 'action' },
  { name: 'resume', desc: 'Open the session history picker', kind: 'action' },
  { name: 'rename', desc: 'Rename current session', kind: 'action' },
  { name: 'agents', desc: 'Show subagents available in this session', kind: 'info' },
  { name: 'mcp', desc: 'Show MCP server status', kind: 'info' },
  { name: 'memory', desc: 'Open the memory editor', kind: 'action' },
  { name: 'init', desc: 'Create or refresh CLAUDE.md for this project', kind: 'prompt' },
  { name: 'doctor', desc: 'Diagnose session health', kind: 'info' },
  { name: 'context', desc: 'Show context-window breakdown', kind: 'info' },
  { name: 'config', desc: 'Open settings', kind: 'action' },
  { name: 'permissions', desc: 'Show current tool permissions', kind: 'info' },
  { name: 'add-dir', desc: 'Add a directory to allowed file access', kind: 'action' },
  { name: 'theme', desc: 'Open the theme picker', kind: 'action' },
  { name: 'plugin', desc: 'List active plugins and skills', kind: 'info' },
  { name: 'status', desc: 'Show session status summary', kind: 'info' },
  { name: 'cost', desc: 'Toggle the cost widget', kind: 'action' },
  { name: 'login', desc: 'Sign this tab\'s Claude account in (opens the account menu)', kind: 'action' },
  { name: 'logout', desc: 'Open Claude account sign-out', kind: 'action' },
  { name: 'plan', desc: 'Toggle plan mode', kind: 'action' },
  { name: 'btw', desc: 'Add context while Claude is processing (Shift+Enter)', kind: 'info' },
  // `needs` names a bridge capability: hidden until the running server has it.
  { name: 'reload-skills', desc: 'Reload skills and commands from disk', kind: 'action', needs: 'reload_skills' },
  { name: 'tools', desc: 'Limit this tab\'s tools: full, read-only or no-web', kind: 'action', needs: 'tool_policy' },
  { name: 'session', desc: 'Session settings: fast mode, thinking, limits, directories, plugins, sandbox', kind: 'action', needs: 'session_settings' },
  { name: 'fast', desc: 'Turn fast mode on or off for this tab', kind: 'action', needs: 'session_settings' },
  { name: 'output-style', desc: 'Switch the output style for this tab', kind: 'action', needs: 'session_settings' },
  { name: 'budget', desc: 'Set a spend limit in USD for this tab (0 removes it)', kind: 'action', needs: 'session_settings' },
  { name: 'reload-plugins', desc: 'Reload plugins without restarting the session', kind: 'action', needs: 'reload_plugins' },
  { name: 'tasks', desc: 'Background work of this tab: running tasks (with stop) and scheduled wakeups', kind: 'info' },
  { name: 'usage', desc: 'This session\'s cost and the plan\'s usage limits', kind: 'info', needs: 'session_requests' },
  { name: 'account', desc: 'Choose and manage the Claude account of this tab (the header account menu)', kind: 'action', needs: 'accounts' },
  { name: 'effective-settings', desc: 'The Claude Code settings in effect here, and the file each comes from', kind: 'info', needs: 'settings_view' },
];

// ── View modes (normal | transcript | focus) — Ctrl+O cycles ──
const VIEW_MODES = ['normal', 'transcript', 'focus'];
const VIEW_MODE_LABELS = { normal: 'Normal', transcript: 'Transcript', focus: 'Focus' };

// ── Build panel DOM ──
function buildPanel() {
  const panel = document.createElement('div');
  panel.id = 'claude-panel';
  panel.className = 'claude-panel';
  panel.innerHTML = `
    <div class="cp-resize-handle"></div>
    <div class="cp-header">
      <button class="cp-session-btn" id="cp-session-btn">
        <span class="cp-session-label">New chat</span>
        <span class="cp-dd-arrow">&#x25BE;</span>
      </button>
      <button class="cp-header-rename-btn" id="cp-header-rename" title="Rename session">
        <svg viewBox="0 0 24 24"><path d="M17 3a2.83 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/><path d="m15 5 4 4"/></svg>
      </button>
      <div class="cp-header-actions">
        <button class="cp-header-btn cp-new-btn" data-tooltip="New session">
          <svg viewBox="0 0 24 24"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
        </button>
        <button class="cp-header-btn cp-bg-btn" id="cp-bg-btn" type="button" data-tooltip="Background tasks" aria-label="Background tasks" aria-pressed="false" hidden>
          <svg viewBox="0 0 24 24"><polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/></svg>
        </button>
        <button class="cp-header-btn cp-cog-btn" id="cp-cog-btn" type="button" data-tooltip="Context settings" aria-label="Context settings" aria-haspopup="dialog" aria-expanded="false" aria-controls="cp-context-popover">
          <svg viewBox="0 0 24 24"><path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/></svg>
          <span class="cp-cog-dot" hidden></span>
        </button>
        <button class="cp-header-btn cp-minimize-btn" data-tooltip="Minimize to pill">
          <svg viewBox="0 0 24 24"><line x1="5" y1="12" x2="19" y2="12"/></svg>
        </button>
        <button class="cp-header-btn cp-close-btn" data-tooltip="End session">
          <svg viewBox="0 0 24 24"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
        </button>
        <button class="cp-header-btn cp-slide-btn" data-tooltip="Slide panel">
          <svg viewBox="0 0 24 24"><polyline points="9 18 15 12 9 6"/></svg>
        </button>
      </div>
      <div class="cp-session-menu" id="cp-session-menu"></div>
    </div>
    <div class="cp-messages-container" id="cp-messages-container"></div>
    <div class="cp-browser-embed" id="cp-browser-embed">
      <div class="cp-browser-toolbar">
        <div class="cp-browser-nav">
          <button class="cp-browser-nav-btn cp-browser-back" title="Back"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="15 18 9 12 15 6"/></svg></button>
          <button class="cp-browser-nav-btn cp-browser-fwd" title="Forward"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="9 18 15 12 9 6"/></svg></button>
          <button class="cp-browser-nav-btn cp-browser-reload" title="Reload"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg></button>
        </div>
        <div class="cp-browser-url-wrap"><input class="cp-browser-url" type="text" spellcheck="false" autocomplete="off" placeholder="URL"></div>
        <button class="cp-browser-detach" title="Detach to floating window"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/></svg></button>
        <button class="cp-browser-close-embed" title="Close browser view">&times;</button>
      </div>
      <div class="cp-browser-canvas-wrap"><canvas class="cp-browser-canvas" width="1280" height="800"></canvas></div>
    </div>
    <div class="cp-bottom">
      <div class="cp-queue-tray" id="cp-queue-tray" hidden>
        <div class="cp-queue-header">
          <button class="cp-queue-expand" title="Expand queue">
            <svg viewBox="0 0 16 16" width="10" height="10"><polyline points="4 6 8 10 12 6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>
          </button>
          <span class="cp-queue-title">Queue</span>
          <span class="cp-queue-count">0</span>
          <div class="cp-queue-actions">
            <button class="cp-queue-pause" title="Pause queue processing">
              <svg viewBox="0 0 16 16" width="10" height="10"><rect x="3" y="3" width="3" height="10" fill="currentColor"/><rect x="10" y="3" width="3" height="10" fill="currentColor"/></svg>
            </button>
            <button class="cp-queue-clear" title="Clear all queued">
              <svg viewBox="0 0 16 16" width="10" height="10"><line x1="4" y1="4" x2="12" y2="12" stroke="currentColor" stroke-width="2"/><line x1="12" y1="4" x2="4" y2="12" stroke="currentColor" stroke-width="2"/></svg>
            </button>
          </div>
        </div>
        <div class="cp-queue-items"></div>
      </div>
      <div class="cp-project-bar">
        <div class="cp-dropdown" id="cp-project" data-placeholder="project..." data-tooltip="Project"><span class="cp-dd-label">project...</span><span class="cp-dd-arrow">&#x25BE;</span><div class="cp-dd-menu"></div></div>
        <div class="cp-dropdown cp-dropdown-sm" id="cp-branch" data-placeholder="branch" data-tooltip="Branch"><span class="cp-dd-label">branch</span><span class="cp-dd-arrow">&#x25BE;</span><div class="cp-dd-menu"></div></div>
        <div class="cp-dropdown cp-dropdown-sm" id="cp-recall" data-placeholder="recall" data-tooltip="Recall profile"><span class="cp-dd-label">recall</span><span class="cp-dd-arrow">&#x25BE;</span><div class="cp-dd-menu"></div></div>
        <div class="cp-dropdown cp-dropdown-sm" id="cp-view" data-placeholder="view" data-tooltip="View mode (Ctrl+O)"><span class="cp-dd-label">view</span><span class="cp-dd-arrow">&#x25BE;</span><div class="cp-dd-menu"></div></div>
        <div class="cp-dropdown cp-dropdown-sm" id="cp-mode" data-placeholder="mode" data-tooltip="Permission mode (Shift+Tab cycles)" hidden><span class="cp-dd-label">mode</span><span class="cp-dd-arrow">&#x25BE;</span><div class="cp-dd-menu"></div></div>
        <div class="cp-bar-actions">
          <button class="cp-bar-action" id="cp-action-changelog" data-tooltip="Generate changelog"><svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M4 1.5h8.5v13H4a1.5 1.5 0 01-1.5-1.5V3A1.5 1.5 0 014 1.5z"/><path d="M5.5 5h5M5.5 7.5h3M5.5 10h4"/></svg></button>
          <button class="cp-bar-action" id="cp-action-schedule" data-tooltip="Create schedule"><svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="3" width="12" height="11" rx="1.5"/><path d="M2 6.5h12M5.5 1.5v3M10.5 1.5v3"/></svg></button>
        </div>
      </div>
      <div class="cp-input-area">
        <div class="cp-input-wrap">
          <span class="cp-spin-ring" aria-hidden="true"><i></i></span>
          <div class="cp-image-preview" id="cp-image-preview"></div>
          <div class="cp-input-inner">
            <textarea class="cp-input" id="cp-input" placeholder="Message SynaBun..." rows="1" autocomplete="off" spellcheck="false"></textarea>
            <div class="cp-slash-hints" id="cp-slash-hints"></div>
            <button class="cp-mic" id="cp-mic" title="Hold to speak"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" y1="19" x2="12" y2="23"/><line x1="8" y1="23" x2="16" y2="23"/></svg></button>
            <button class="cp-send" id="cp-send" disabled><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="19" x2="12" y2="5"/><polyline points="5 12 12 5 19 12"/></svg></button>
          </div>
        </div>
      </div>
      <div class="cp-toolbar">
        <div class="cp-toolbar-left">
          <svg class="cp-brand" viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M4.709 15.955l4.72-2.647.08-.23-.08-.128H9.2l-.79-.048-2.698-.073-2.339-.097-2.266-.122-.571-.121L0 11.784l.055-.352.48-.321.686.06 1.52.103 2.278.158 1.652.097 2.449.255h.389l.055-.157-.134-.098-.103-.097-2.358-1.596-2.552-1.688-1.336-.972-.724-.491-.364-.462-.158-1.008.656-.722.881.06.225.061.893.686 1.908 1.476 2.491 1.833.365.304.145-.103.019-.073-.164-.274-1.355-2.446-1.446-2.49-.644-1.032-.17-.619a2.97 2.97 0 01-.104-.729L6.283.134 6.696 0l.996.134.42.364.62 1.414 1.002 2.229 1.555 3.03.456.898.243.832.091.255h.158V9.01l.128-1.706.237-2.095.23-2.695.08-.76.376-.91.747-.492.584.28.48.685-.067.444-.286 1.851-.559 2.903-.364 1.942h.212l.243-.242.985-1.306 1.652-2.064.73-.82.85-.904.547-.431h1.033l.76 1.129-.34 1.166-1.064 1.347-.881 1.142-1.264 1.7-.79 1.36.073.11.188-.02 2.856-.606 1.543-.28 1.841-.315.833.388.091.395-.328.807-1.969.486-2.309.462-3.439.813-.042.03.049.061 1.549.146.662.036h1.622l3.02.225.79.522.474.638-.079.485-1.215.62-1.64-.389-3.829-.91-1.312-.329h-.182v.11l1.093 1.068 2.006 1.81 2.509 2.33.127.578-.322.455-.34-.049-2.205-1.657-.851-.747-1.926-1.62h-.128v.17l.444.649 2.345 3.521.122 1.08-.17.353-.608.213-.668-.122-1.374-1.925-1.415-2.167-1.143-1.943-.14.08-.674 7.254-.316.37-.729.28-.607-.461-.322-.747.322-1.476.389-1.924.315-1.53.286-1.9.17-.632-.012-.042-.14.018-1.434 1.967-2.18 2.945-1.726 1.845-.414.164-.717-.37.067-.662.401-.589 2.388-3.036 1.44-1.882.93-1.086-.006-.158h-.055L4.132 18.56l-1.13.146-.487-.456.061-.746.231-.243 1.908-1.312-.006.006z"/></svg>
          <button class="cp-attach" id="cp-attach" data-tooltip="Attach file">
            <svg viewBox="0 0 24 24" width="13" height="13"><path d="M21.44 11.05l-9.19 9.19a6 6 0 01-8.49-8.49l9.19-9.19a4 4 0 015.66 5.66l-9.2 9.19a2 2 0 01-2.83-2.83l8.49-8.49" fill="none" stroke="currentColor" stroke-width="2"/></svg>
            <span class="cp-attach-badge" hidden></span>
          </button>
        </div>
        <div class="cp-toolbar-right">
          <button class="cp-think-toggle" id="cp-think-toggle" data-effort="off" data-tooltip="Thinking off"><span class="cp-think-icon"><svg viewBox="0 0 16 16" width="10" height="10" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M9 1.5L4 9h4l-1 5.5L12 7H8l1-5.5z"/></svg></span><span class="cp-think-label">Think</span><span class="cp-think-dots"></span></button>
          <button class="cp-auto-toggle" id="cp-auto-toggle" data-tooltip="Auto-approve"><svg class="cp-toggle-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M3 8.5l3.5 3.5 6.5-7"/></svg><span>Auto</span></button>
          <div class="cp-dropdown cp-dropdown-sm" id="cp-model" data-placeholder="model" data-tooltip="Model"><span class="cp-dd-label">model</span><span class="cp-dd-arrow">&#x25BE;</span><div class="cp-dd-menu"></div></div>
          <span class="cp-cost" id="cp-cost">$0.00</span>
        </div>
      </div>
    </div>
  `;
  return panel;
}

// ── Inject styles ──
function injectStyles() {
  if (document.getElementById('claude-panel-styles')) return;
  const style = document.createElement('style');
  style.id = 'claude-panel-styles';
  style.textContent = CP_STYLES + `
    /* ── Panel shell — floating macOS-style container ── */
    .claude-panel {
      position: fixed;
      top: calc(var(--navbar-height, 48px) + 20px); right: 20px;
      width: 22%; min-width: 320px; max-width: 700px;
      bottom: 20px;
      z-index: 200;
      display: flex;
      flex-direction: column;
      background: rgba(18, 18, 20, 0.92);
      backdrop-filter: blur(28px) saturate(1.5);
      -webkit-backdrop-filter: blur(28px) saturate(1.5);
      border: 0.5px solid rgba(255,255,255,0.06);
      border-radius: 16px;
      box-shadow:
        0 0 0 0.5px rgba(0,0,0,0.3),
        0 1px 2px rgba(0,0,0,0.15),
        0 4px 8px rgba(0,0,0,0.12),
        0 12px 24px rgba(0,0,0,0.14),
        0 32px 64px rgba(0,0,0,0.18);
      overflow: visible;
      transform: translateX(calc(100% + 20px));
      transition: transform 0.32s cubic-bezier(0.16, 1, 0.3, 1),
                  opacity 0.28s ease;
      opacity: 0;
    }
    .claude-panel.open {
      transform: translateX(0);
      opacity: 1;
      overflow: visible;
    }
    /* Raise panel above floating terminal windows while a dropdown is open
       so project/branch/recall menus aren't clipped behind them. */
    .claude-panel:has(.cp-dropdown.open) { z-index: 99999; }

    /* ── Resize handle (left edge) ── */
    .cp-resize-handle {
      position: absolute; top: 14px; left: 0; width: 6px; height: calc(100% - 28px);
      cursor: col-resize; z-index: 10; border-radius: 0 3px 3px 0;
    }
    .cp-resize-handle:hover, .cp-resize-handle:active {
      background: linear-gradient(180deg, rgba(255,255,255,0.06), transparent 50%, rgba(255,255,255,0.06));
    }

    /* ── Messages container (holds per-tab message divs) ── */
    .cp-messages-container {
      flex: 1; overflow: hidden; position: relative;
      margin: 6px 8px 6px;
      background: rgba(0,0,0,0.18);
      border-radius: 12px;
      border: 1px solid rgba(255,255,255,0.03);
      box-shadow: inset 0 1px 3px rgba(0,0,0,0.2);
    }
    .cp-messages {
      position: absolute; inset: 0;
      overflow-y: auto;
      padding: 12px 0 6px;
      display: flex; flex-direction: column; gap: 0;
      scrollbar-width: thin;
      scrollbar-color: rgba(255,255,255,0.2) transparent;
      opacity: 1; transform: translateY(0);
      contain: layout style;
    }
    .cp-messages.cp-tab-enter {
      animation: cp-tab-in 0.25s cubic-bezier(0.2, 0, 0.2, 1) forwards;
    }
    .cp-messages.cp-tab-exit {
      animation: cp-tab-out 0.18s cubic-bezier(0.4, 0, 1, 1) forwards;
      pointer-events: none;
    }
    @keyframes cp-tab-in {
      0% { opacity: 0; transform: translateY(8px); }
      100% { opacity: 1; transform: translateY(0); }
    }
    @keyframes cp-tab-out {
      0% { opacity: 1; transform: translateY(0); }
      100% { opacity: 0; transform: translateY(-6px); }
    }
    .cp-messages::before {
      content: ''; margin-top: auto;
    }
    .cp-messages::-webkit-scrollbar { width: 10px; }
    .cp-messages::-webkit-scrollbar-track { background: transparent; }
    .cp-messages::-webkit-scrollbar-thumb { background: rgba(255,255,255,0.2); border-radius: 5px; min-height: 40px; }
    .cp-messages::-webkit-scrollbar-thumb:hover { background: rgba(255,255,255,0.35); }

    /* ── Empty state (blank panel — no messages yet) ── */
    .cp-empty {
      display: flex; flex-direction: column; align-items: center; justify-content: center;
      height: 100%; gap: 8px; padding: 40px 20px; text-align: center; pointer-events: none;
    }
    .cp-empty-logo { display: flex; align-items: center; justify-content: center; }
    .cp-empty-logo svg { width: 32px; height: 32px; opacity: 0.25; fill: currentColor; }
    .cp-empty-name { font-size: 13px; font-weight: 500; color: rgba(255,255,255,0.35); letter-spacing: 0.02em; }
    .cp-empty-hint { font-size: 11px; color: rgba(255,255,255,0.2); }
    .cp-messages:has(.msg) .cp-empty,
    .cp-messages:has(.msg-status) .cp-empty { display: none; }

    /* ── CLI banner (ui-cli-banner.js): its rules are in cp/cp-styles.js ── */

    /* ── Browser embed (live screencast inside panel) ── */
    .cp-browser-embed {
      display: none;
      flex-direction: column;
      margin: 6px 8px;
      border: 1px solid rgba(255,255,255,0.08);
      border-radius: 10px;
      background: rgba(0,0,0,0.3);
      overflow: hidden;
    }
    .cp-browser-embed.active {
      display: flex;
      flex-shrink: 0;
    }
    .cp-browser-toolbar {
      display: flex;
      align-items: center;
      gap: 4px;
      padding: 4px 8px;
      background: rgba(0,0,0,0.35);
      border-bottom: 1px solid rgba(255,255,255,0.04);
      border-radius: 10px 10px 0 0;
      flex-shrink: 0;
      height: 30px;
    }
    .cp-browser-nav {
      display: flex;
      gap: 1px;
    }
    .cp-browser-nav-btn {
      background: none; border: none; color: rgba(255,255,255,0.4);
      cursor: pointer; padding: 2px; width: 20px; height: 20px;
      display: flex; align-items: center; justify-content: center;
      border-radius: 4px;
    }
    .cp-browser-nav-btn:hover { color: rgba(255,255,255,0.8); background: rgba(255,255,255,0.06); }
    .cp-browser-nav-btn svg { width: 12px; height: 12px; }
    .cp-browser-url-wrap {
      flex: 1; min-width: 0;
    }
    .cp-browser-url {
      width: 100%;
      background: rgba(255,255,255,0.05);
      border: 1px solid rgba(255,255,255,0.06);
      border-radius: 4px;
      color: rgba(255,255,255,0.6);
      font-size: 10px;
      font-family: 'JetBrains Mono', monospace;
      padding: 2px 6px;
      height: 20px;
      outline: none;
    }
    .cp-browser-url:focus {
      border-color: rgba(255,255,255,0.15);
      color: rgba(255,255,255,0.8);
    }
    .cp-browser-detach, .cp-browser-close-embed {
      background: none; border: none; color: rgba(255,255,255,0.35);
      cursor: pointer; padding: 2px; width: 20px; height: 20px;
      display: flex; align-items: center; justify-content: center;
      border-radius: 4px; font-size: 14px; line-height: 1;
    }
    .cp-browser-detach:hover, .cp-browser-close-embed:hover {
      color: rgba(255,255,255,0.8); background: rgba(255,255,255,0.06);
    }
    .cp-browser-detach svg { width: 12px; height: 12px; }
    .cp-browser-canvas-wrap {
      width: 100%;
      aspect-ratio: 16 / 10;
      overflow: hidden;
      position: relative;
      background: #0a0a0a;
    }
    .cp-browser-canvas {
      width: 100%;
      height: 100%;
      object-fit: contain;
      display: block;
      cursor: pointer;
    }
    .cp-browser-canvas:focus {
      outline: 1px solid rgba(255,255,255,0.1);
      outline-offset: -1px;
    }
    @keyframes cp-browser-slide-in {
      0% { opacity: 0; max-height: 0; }
      100% { opacity: 1; max-height: 50vh; }
    }
    .cp-browser-embed.cp-browser-enter {
      animation: cp-browser-slide-in 0.3s cubic-bezier(0.2, 0, 0.2, 1) forwards;
    }

    /* ── User messages ── */
    .cp-messages .msg { padding: 3px 14px; }
    .cp-messages .msg-user { display: flex; justify-content: flex-end; padding: 10px 14px 4px; }
    .cp-messages .msg-bubble {
      background: var(--s-light);
      border: 1px solid var(--b-light);
      border-radius: 16px 16px 4px 16px;
      padding: 8px 14px; max-width: 82%;
      font-size: 12px; color: var(--t-bright);
      white-space: pre-wrap; word-break: break-word; line-height: 1.55;
      font-family: 'Inter', -apple-system, sans-serif;
    }

    /* ── Assistant messages ── */
    .cp-messages .msg-assistant { display: flex; gap: 10px; align-items: flex-start; padding: 8px 14px; }
    .cp-messages .msg-avatar {
      width: 24px; height: 24px; border-radius: 7px;
      background: rgba(255,255,255,0.06);
      display: flex; align-items: center; justify-content: center;
      flex-shrink: 0; margin-top: 2px;
      color: rgba(255,255,255,0.5);
    }
    .cp-messages .msg-avatar svg { width: 14px; height: 14px; }
    .cp-messages .msg-content { flex: 1; min-width: 0; }
    /* An answer's prose, tables and code are the shared reading layer (./ui-output.js): one system for the six
       side panels. A tag is never styled here again; this panel's own voice is its font. */
    .cp-messages .msg-body { font-family: 'Inter', -apple-system, sans-serif; }

    /* ── Tool cards ── */
    .cp-messages .tool-card {
      border: 1px solid var(--b-subtle); border-radius: 8px;
      margin: 8px 0; overflow: hidden; font-size: 11px;
      background: var(--s-subtle); transition: border-color 0.2s;
    }
    .cp-messages .msg-content > *:first-child { margin-top: 0; }
    .cp-messages .msg-content > *:last-child { margin-bottom: 0; }
    .cp-messages .msg-body + .tool-card,
    .cp-messages .msg-body + .msg-thinking,
    .cp-messages .msg-body + .plan-card,
    .cp-messages .msg-body + .ask-card,
    .cp-messages .msg-body + .post-plan-card,
    .cp-messages .msg-body + .perm-card { margin-top: 12px; }
    .cp-messages .tool-card:hover { border-color: var(--b-light); }
    .cp-messages .tool-card.tool-ok { border-left: 3px solid rgba(100,200,120,0.5); }
    .cp-messages .tool-card.tool-error { border-left: 3px solid rgba(255,82,82,0.5); }
    .cp-messages .tool-hdr {
      display: flex; align-items: center; gap: 7px;
      padding: 5px 10px; cursor: pointer; user-select: none; transition: background 0.15s;
    }
    .cp-messages .tool-hdr:hover { background: var(--s-hover); }
    .cp-messages .tool-icon {
      width: 20px; height: 20px; display: flex; align-items: center; justify-content: center;
      color: var(--t-primary); background: var(--s-light); border-radius: 5px;
    }
    .cp-messages .tool-icon svg { width: 12px; height: 12px; }
    .cp-messages .tool-name { font-family: 'JetBrains Mono', monospace; color: var(--t-primary); font-weight: 600; font-size: 10.5px; }
    .cp-messages .tool-detail { font-family: 'JetBrains Mono', monospace; color: var(--t-faint); font-size: 10px; flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .cp-messages .tool-chevron { color: var(--t-faint); font-size: 13px; transition: transform 0.2s; }
    .cp-messages .tool-card.open .tool-chevron { transform: rotate(90deg); color: var(--t-secondary); }
    .cp-messages .tool-body { display: none; border-top: 1px solid var(--b-subtle); }
    .cp-messages .tool-card.open .tool-body { display: block; }
    .cp-messages .tool-section-label { font-size: 8.5px; color: var(--t-faint); padding: 5px 10px 2px; font-family: 'JetBrains Mono', monospace; letter-spacing: 0.1em; text-transform: uppercase; font-weight: 700; }
    .cp-messages .tool-section { padding: 4px 10px 6px; font-family: 'JetBrains Mono', monospace; font-size: 10px; color: var(--t-muted); white-space: pre-wrap; word-break: break-all; max-height: 200px; overflow-y: auto; margin: 0; background: none; border: none; }

    /* ── SynaBun branded tool cards ── */
    .cp-messages .synabun-card { border-color: rgba(255,195,0,0.15); background: rgba(255,195,0,0.025); }
    .cp-messages .synabun-card:hover { border-color: rgba(255,195,0,0.25); }
    .cp-messages .synabun-card.tool-ok { border-left: 3px solid rgba(255,195,0,0.5); }
    .cp-messages .synabun-card.tool-error { border-left: 3px solid rgba(255,82,82,0.5); }
    .cp-messages .synabun-icon { background: rgba(255,195,0,0.10); color: rgba(255,210,60,0.85); }
    .cp-messages .synabun-name { color: rgba(255,210,60,0.85); }
    .cp-messages .synabun-section-label { color: rgba(255,195,0,0.45) !important; }
    .cp-messages .synabun-input { white-space: normal !important; word-break: normal !important; }
    .synabun-kv { padding: 2px 0; display: flex; gap: 6px; align-items: baseline; font-size: 10px; line-height: 1.4; font-family: 'JetBrains Mono', monospace; color: var(--t-muted); }
    .synabun-kv-key { color: rgba(255,210,60,0.55); font-weight: 600; flex-shrink: 0; min-width: 55px; }
    .synabun-kv-key::after { content: ':'; }
    .synabun-tag { display: inline-block; background: rgba(255,195,0,0.08); border: 1px solid rgba(255,195,0,0.15); border-radius: 3px; padding: 0 4px; font-size: 9px; color: rgba(255,210,60,0.7); margin-right: 3px; }
    .synabun-value { color: rgba(255,210,60,0.8); font-weight: 600; }
    .cp-messages .synabun-result { white-space: normal !important; word-break: normal !important; max-height: 400px !important; }
    .synabun-recall-results { display: flex; flex-direction: column; gap: 6px; }
    .synabun-recall-header { font-size: 9px; color: rgba(255,210,60,0.5); font-weight: 600; text-transform: uppercase; letter-spacing: 0.3px; padding-bottom: 4px; border-bottom: 1px solid rgba(255,195,0,0.08); font-family: 'JetBrains Mono', monospace; }
    .synabun-memory-card { background: rgba(255,195,0,0.03); border: 1px solid rgba(255,195,0,0.08); border-radius: 6px; padding: 6px 8px; transition: border-color 0.15s; }
    .synabun-memory-card:hover { border-color: rgba(255,195,0,0.2); }
    .synabun-mem-header { display: flex; align-items: center; gap: 6px; margin-bottom: 3px; }
    .synabun-mem-score { background: rgba(255,195,0,0.12); color: rgba(255,210,60,0.9); font-size: 9px; font-weight: 700; padding: 1px 5px; border-radius: 3px; font-family: 'JetBrains Mono', monospace; flex-shrink: 0; }
    .synabun-mem-imp { font-size: 8px; color: rgba(255,195,0,0.4); font-family: 'JetBrains Mono', monospace; flex-shrink: 0; }
    .synabun-mem-cat { font-size: 9px; color: var(--t-secondary); flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-family: 'JetBrains Mono', monospace; }
    .synabun-mem-age { font-size: 8.5px; color: var(--t-faint); flex-shrink: 0; font-family: 'JetBrains Mono', monospace; }
    .synabun-mem-tags { display: flex; gap: 3px; flex-wrap: wrap; margin: 3px 0; }
    .synabun-mem-content { font-size: 10px; color: var(--t-primary); line-height: 1.4; white-space: pre-wrap; word-break: break-word; max-height: 60px; overflow: hidden; mask-image: linear-gradient(to bottom, #fff 75%, transparent 100%); -webkit-mask-image: linear-gradient(to bottom, #fff 75%, transparent 100%); }
    .synabun-mem-id { font-size: 8px; color: var(--t-faint); font-family: 'JetBrains Mono', monospace; margin-top: 3px; opacity: 0.5; }
    .synabun-mem-files { font-size: 9px; color: var(--t-faint); margin-top: 2px; font-family: 'JetBrains Mono', monospace; }
    .synabun-confirmation { display: flex; align-items: flex-start; gap: 8px; padding: 4px 0; }
    .synabun-confirm-icon { width: 20px; height: 20px; border-radius: 50%; display: flex; align-items: center; justify-content: center; flex-shrink: 0; background: rgba(255,195,0,0.10); color: rgba(255,210,60,0.8); }
    .synabun-confirm-icon svg { width: 11px; height: 11px; }
    .synabun-confirm-body { flex: 1; font-size: 10px; color: var(--t-primary); line-height: 1.5; font-family: 'JetBrains Mono', monospace; }
    .synabun-confirm-action { font-size: 9px; color: rgba(255,210,60,0.55); font-weight: 600; text-transform: uppercase; letter-spacing: 0.3px; margin-bottom: 2px; }
    .synabun-result-pre { margin: 0; background: none; border: none; white-space: pre-wrap; word-break: break-all; font-size: 10px; color: var(--t-muted); font-family: 'JetBrains Mono', monospace; }
    .synabun-stats-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 4px 12px; font-size: 10px; font-family: 'JetBrains Mono', monospace; }
    .synabun-stats-label { color: var(--t-faint); }
    .synabun-stats-value { color: rgba(255,210,60,0.8); font-weight: 600; }
    .perm-card.synabun-perm.active-perm { border-color: rgba(255,195,0,0.3); background: rgba(255,195,0,0.04); }
    .synabun-perm .perm-header { color: rgba(255,210,60,0.7); }
    .synabun-perm .perm-tool-icon { background: rgba(255,195,0,0.10); color: rgba(255,210,60,0.85); }
    .synabun-summary { color: rgba(255,195,0,0.35) !important; }

    /* ── AskUserQuestion interactive cards ── */
    .ask-card {
      background: rgba(255,255,255,0.02);
      border: 1px solid rgba(255,255,255,0.07);
      border-radius: 10px;
      padding: 14px 16px 16px;
      margin-top: 10px;
      box-sizing: border-box;
    }
    .ask-card + .ask-card { margin-top: 22px; }
    .ask-header {
      font-size: 10px; font-weight: 600; color: rgba(255,255,255,0.5);
      letter-spacing: 0.5px; margin-bottom: 10px;
      text-transform: uppercase;
      font-family: 'JetBrains Mono', monospace;
      display: flex; align-items: center; gap: 6px;
    }
    .ask-question {
      font-size: 12px; color: rgba(255,255,255,0.78);
      margin-bottom: 12px;
      line-height: 1.5;
    }
    .ask-options { display: flex; flex-direction: column; gap: 6px; }
    .ask-option {
      display: flex; align-items: flex-start; gap: 10px;
      padding: 9px 12px; border-radius: 7px; cursor: pointer;
      background: transparent;
      border: 1px solid rgba(255,255,255,0.06);
      text-align: left; transition: background 0.12s, border-color 0.12s;
      width: 100%; box-sizing: border-box;
    }
    .ask-option::before {
      content: '';
      width: 13px; height: 13px; flex-shrink: 0; margin-top: 2px;
      border: 1.5px solid rgba(255,255,255,0.14); border-radius: 50%;
      transition: border-color 0.12s, background 0.12s;
    }
    .ask-option:hover:not(:disabled) {
      background: rgba(255,255,255,0.04);
      border-color: rgba(255,255,255,0.11);
    }
    .ask-option:hover:not(:disabled)::before {
      border-color: rgba(255,255,255,0.3);
    }
    .ask-option.selected {
      background: rgba(255,255,255,0.05);
      border-color: rgba(255,255,255,0.14);
    }
    .ask-option.selected::before {
      border-color: rgba(255,255,255,0.6);
      background: rgba(255,255,255,0.6);
      box-shadow: inset 0 0 0 2px rgba(14,14,18,0.9);
    }
    /* Multi-select: square checkbox instead of circle radio */
    .ask-options.multi .ask-option::before { border-radius: 3px; }
    .ask-options.multi .ask-option.selected::before { border-radius: 3px; }
    .ask-multi-hint {
      font-size: 9px; color: rgba(255,255,255,0.3);
      font-family: 'JetBrains Mono', monospace;
      font-style: italic; margin-bottom: 8px;
    }
    .ask-option:disabled:not(.selected) { opacity: 0.3; cursor: default; }
    .ask-option-wrap { display: flex; flex-direction: column; gap: 3px; min-width: 0; flex: 1; }
    .ask-option-label {
      font-size: 11.5px; font-weight: 500; color: rgba(255,255,255,0.82);
      line-height: 1.35;
    }
    .ask-option-desc {
      font-size: 10px; color: rgba(255,255,255,0.38); line-height: 1.4;
    }
    .ask-hint {
      font-size: 10px; color: rgba(255,255,255,0.25);
      font-family: 'JetBrains Mono', monospace; font-style: italic;
    }
    /* ── Batched submit bar ── */
    .ask-submit-bar {
      display: flex; justify-content: flex-end; align-items: center;
      margin-top: 14px; padding-top: 12px;
      border-top: 1px solid rgba(255,255,255,0.05);
    }
    .ask-submit {
      font-size: 10px; font-weight: 600; font-family: 'JetBrains Mono', monospace;
      padding: 7px 16px; border-radius: 6px; cursor: pointer;
      background: rgba(255,255,255,0.06);
      border: 1px solid rgba(255,255,255,0.10);
      color: rgba(255,255,255,0.35);
      transition: all 0.12s; letter-spacing: 0.5px;
      text-transform: uppercase;
    }
    .ask-submit:disabled { opacity: 0.35; cursor: default; }
    .ask-submit:not(:disabled) { color: rgba(255,255,255,0.85); }
    .ask-submit:not(:disabled):hover {
      background: rgba(255,255,255,0.10);
      border-color: rgba(255,255,255,0.20);
    }
    .ask-text-input {
      width: 100%; padding: 8px 10px; border-radius: 6px;
      background: rgba(255,255,255,0.03); border: 1px solid rgba(255,255,255,0.08);
      color: rgba(255,255,255,0.85); font-size: 11px;
      font-family: 'JetBrains Mono', monospace; outline: none;
      transition: border-color 0.12s, background 0.12s;
      box-sizing: border-box;
    }
    .ask-text-input:focus {
      border-color: rgba(255,255,255,0.22);
      background: rgba(255,255,255,0.04);
    }
    .ask-text-input::placeholder { color: rgba(255,255,255,0.22); }
    .ask-text-input:disabled { opacity: 0.4; cursor: default; }
    .ask-or-type {
      font-size: 9px; color: rgba(255,255,255,0.3);
      font-family: 'JetBrains Mono', monospace;
      letter-spacing: 0.6px; text-transform: uppercase;
      margin: 14px 0 8px; padding-top: 10px;
      border-top: 1px dashed rgba(255,255,255,0.06);
      text-align: center;
    }
    /* Separate consecutive questions inside a single ask-card:
       the previous question's custom-answer input sits directly above
       the next question's header/text — push it down with a divider. */
    .ask-text-input + .ask-header,
    .ask-text-input + .ask-question {
      margin-top: 24px;
      padding-top: 20px;
      border-top: 1px solid rgba(255,255,255,0.08);
    }

    /* ── SynaBun-branded ask card ── */
    .ask-card.synabun-ask { position: relative; overflow: hidden; }
    .ask-card.synabun-ask .ask-header,
    .ask-card.synabun-ask .ask-question,
    .ask-card.synabun-ask .ask-options,
    .ask-card.synabun-ask .ask-hint { position: relative; z-index: 1; }
    .synabun-ask-bg-logo {
      position: absolute;
      right: 10px;
      top: 6px;
      transform: scale(0.85);
      width: 28px;
      opacity: 0;
      transition: opacity 0.4s ease,
                  transform 0.4s ease;
      pointer-events: none;
      z-index: 0;
    }
    .synabun-ask-bg-logo img {
      width: 100%;
      height: auto;
      opacity: 0.05;
    }
    .synabun-ask:hover .synabun-ask-bg-logo {
      opacity: 1;
      transform: scale(1);
    }

    /* ── Plan cards (inline rendered markdown) ── */
    .cp-messages .plan-card {
      border: 1px solid rgba(255,255,255,0.07); border-radius: 8px;
      margin: 8px 0; overflow: hidden; font-size: 11px;
      background: rgba(255,255,255,0.02);
    }
    .cp-messages .plan-card[open] { border-color: rgba(255,255,255,0.12); }
    .cp-messages .plan-card > summary {
      display: flex; align-items: center; gap: 7px;
      padding: 5px 10px; cursor: pointer; user-select: none;
      list-style: none; transition: background 0.12s;
    }
    .cp-messages .plan-card > summary::-webkit-details-marker { display: none; }
    .cp-messages .plan-card > summary:hover { background: rgba(255,255,255,0.04); }
    .cp-messages .plan-card .plan-icon {
      width: 20px; height: 20px; display: flex; align-items: center; justify-content: center;
      font-size: 9px; font-weight: 700; color: rgba(130,200,140,0.8);
      background: rgba(130,200,140,0.08); border-radius: 5px;
      font-family: 'JetBrains Mono', monospace;
    }
    .cp-messages .plan-card .plan-label {
      font-family: 'JetBrains Mono', monospace; color: rgba(255,255,255,0.55);
      font-weight: 600; font-size: 10.5px;
    }
    .cp-messages .plan-card .plan-file {
      font-family: 'JetBrains Mono', monospace; color: var(--t-faint);
      font-size: 10px; flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
    }
    .cp-messages .plan-card .plan-chevron {
      color: var(--t-faint); font-size: 13px; transition: transform 0.2s;
    }
    .cp-messages .plan-card[open] .plan-chevron { transform: rotate(90deg); color: rgba(255,255,255,0.4); }
    .cp-messages .plan-card .plan-body {
      border-top: 1px solid rgba(255,255,255,0.05); padding: 8px 12px;
    }

    /* ── Post-plan action card ── */
    .post-plan-card {
      border: 1px solid rgba(255,255,255,0.07);
      border-radius: 8px; padding: 8px 10px;
      margin-top: 8px; position: relative;
      background: rgba(255,255,255,0.02);
      transition: opacity 0.3s, border-color 0.12s;
    }
    .post-plan-card:hover { border-color: rgba(255,255,255,0.12); }
    .post-plan-header {
      font-size: 8.5px; font-weight: 700; color: rgba(255,255,255,0.4);
      letter-spacing: 0.6px; margin-bottom: 6px;
      font-family: 'JetBrains Mono', monospace; text-transform: uppercase;
    }
    .post-plan-actions {
      display: flex; gap: 6px; align-items: center; flex-wrap: wrap;
    }
    .post-plan-action {
      padding: 4px 10px; border-radius: 5px; font-size: 10px; font-weight: 600;
      cursor: pointer; border: 1px solid transparent; transition: all 0.12s;
      font-family: 'JetBrains Mono', monospace;
    }
    .post-plan-action.pp-primary {
      background: rgba(130,200,140,0.08); color: rgba(160,210,165,0.8);
      border-color: rgba(130,200,140,0.12);
    }
    .post-plan-action.pp-primary:hover {
      background: rgba(130,200,140,0.14); color: rgba(170,220,175,0.95);
      border-color: rgba(130,200,140,0.22);
    }
    .post-plan-action.pp-secondary {
      background: rgba(255,255,255,0.03); color: rgba(255,255,255,0.35);
      border-color: rgba(255,255,255,0.06);
    }
    .post-plan-action.pp-secondary:hover {
      background: rgba(255,255,255,0.06); color: rgba(255,255,255,0.6);
      border-color: rgba(255,255,255,0.12);
    }

    /* ── Permission prompt cards ── */
    .perm-card {
      background: var(--s-subtle);
      border: 1px solid var(--b-subtle);
      border-radius: 8px; padding: 8px 10px;
      margin-top: 8px; transition: opacity 0.3s, border-color 0.2s, box-shadow 0.3s;
    }
    .perm-card { position: relative; }
    /* A card that waits on you turns an amber ring inside its edge: the shared .cp-spin-ring (with the
       composer's, below), turning only while the card is .active-perm. */
    .perm-card > .cp-spin-ring { border-radius: 8px; }
    .perm-card > .cp-spin-ring > i {
      background: conic-gradient(
        rgba(245,180,60,0.0) 0%,
        rgba(245,180,60,0.55) 25%,
        rgba(245,180,60,0.1) 50%,
        rgba(245,180,60,0.55) 75%,
        rgba(245,180,60,0.0) 100%
      );
    }
    .perm-card.active-perm {
      border-color: rgba(245,180,60,0.25);
      background: rgba(245,180,60,0.04);
      box-shadow: 0 0 16px rgba(245,180,60,0.08), 0 0 40px rgba(245,180,60,0.04);
      animation: cp-perm-glow 2.5s ease-in-out infinite;
    }
    .perm-card.active-perm > .cp-spin-ring { opacity: 1; }
    .perm-card.active-perm > .cp-spin-ring > i {
      animation: cp-spin-ring-turn 3s linear infinite;
      will-change: rotate;
    }
    .perm-card:hover { border-color: var(--b-light); }
    .perm-card.active-perm:hover { border-color: rgba(245,180,60,0.4); }
    .perm-header {
      font-size: 8.5px; font-weight: 700; color: rgba(245,180,60,0.7);
      letter-spacing: 0.6px; margin-bottom: 5px;
      font-family: 'JetBrains Mono', monospace; text-transform: uppercase;
    }
    .perm-tool-line {
      display: flex; align-items: center; gap: 7px; margin-bottom: 4px;
    }
    .perm-tool-icon {
      width: 20px; height: 20px; border-radius: 5px;
      display: flex; align-items: center; justify-content: center;
      background: var(--s-light); color: var(--t-primary);
    }
    .perm-tool-icon svg { width: 12px; height: 12px; }
    .perm-tool-name { font-size: 10.5px; font-weight: 600; font-family: 'JetBrains Mono', monospace; color: var(--t-primary); }
    .perm-detail {
      font-size: 10px; font-family: 'JetBrains Mono', monospace;
      color: var(--t-faint); word-break: break-all; margin-bottom: 6px;
      overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
    }
    .perm-actions { display: flex; gap: 6px; align-items: center; }
    .perm-btn {
      padding: 4px 10px; border-radius: 5px; font-size: 10px; font-weight: 600;
      cursor: pointer; border: 1px solid transparent; transition: all 0.15s;
      display: flex; align-items: center; gap: 3px;
      font-family: 'JetBrains Mono', monospace;
    }
    .perm-btn-icon { width: 10px; height: 10px; display: flex; align-items: center; }
    .perm-btn-icon svg { width: 9px; height: 9px; }
    .perm-btn-allow { background: rgba(245,180,60,0.12); color: rgba(245,195,90,0.85); border-color: rgba(245,180,60,0.2); }
    .perm-btn-allow:hover:not(:disabled) { background: rgba(245,180,60,0.2); color: rgba(245,200,100,1); border-color: rgba(245,180,60,0.35); }
    .perm-btn-deny { background: rgba(255,255,255,0.03); color: rgba(255,255,255,0.35); border-color: rgba(255,255,255,0.06); }
    .perm-btn-deny:hover:not(:disabled) { background: rgba(255,80,80,0.08); color: rgba(255,120,120,0.7); border-color: rgba(255,80,80,0.15); }
    .perm-btn-always { background: rgba(255,255,255,0.04); color: rgba(255,255,255,0.45); border-color: rgba(255,255,255,0.08); }
    .perm-btn-always:hover:not(:disabled) { background: rgba(245,180,60,0.12); color: rgba(245,195,90,0.85); border-color: rgba(245,180,60,0.2); }
    .perm-status {
      font-size: 9px; font-weight: 600; font-family: 'JetBrains Mono', monospace;
      color: var(--t-faint); letter-spacing: 0.3px; margin-left: auto;
    }
    .perm-card.resolved { opacity: 0.45; box-shadow: none; animation: none; background: var(--s-subtle); border-color: var(--b-subtle); }
    .perm-card.resolved .perm-btn { pointer-events: none; }
    .perm-card.resolved .perm-btn-allow, .perm-card.resolved .perm-btn-always { background: rgba(255,255,255,0.06); color: rgba(255,255,255,0.4); border-color: rgba(255,255,255,0.08); }
    .perm-card.resolved .perm-header { color: var(--t-faint); }

    /* ── Status / errors / thinking ── */
    .cp-messages .msg-status { padding: 2px 14px 2px 48px; font-size: 10px; color: var(--t-faint); font-family: 'JetBrains Mono', monospace; }
    .cp-messages .msg-error { padding: 4px 14px 4px 48px; font-size: 10.5px; color: #ff5252; font-family: 'JetBrains Mono', monospace; }
    .cp-messages .msg-warn { padding: 4px 14px 4px 48px; font-size: 10.5px; color: #e0a33e; font-family: 'JetBrains Mono', monospace; white-space: pre-wrap; }
    .cp-messages .msg-tools-summary {
      font-size: 9.5px; font-family: 'JetBrains Mono', monospace;
      color: rgba(255,255,255,0.2); padding: 3px 0; margin-top: 2px;
      white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
    }
    .cp-messages .thinking { display: flex; gap: 10px; align-items: center; padding: 10px 14px; }
    .cp-messages .think-avatar {
      width: 24px; height: 24px; border-radius: 7px;
      background: rgba(255,255,255,0.06);
      display: flex; align-items: center; justify-content: center;
      flex-shrink: 0; color: rgba(255,255,255,0.5);
    }
    .cp-messages .think-avatar svg { width: 14px; height: 14px; }
    .cp-messages .think-dots { display: flex; gap: 5px; align-items: center; }
    .cp-messages .think-dots span { width: 4px; height: 4px; border-radius: 50%; background: var(--t-secondary); animation: cp-pulse 1.4s ease-in-out infinite; }
    .cp-messages .think-dots span:nth-child(2) { animation-delay: 0.2s; }
    .cp-messages .think-dots span:nth-child(3) { animation-delay: 0.4s; }
    @keyframes cp-pulse { 0%,80%,100% { opacity: 0.15; transform: scale(0.6); } 40% { opacity: 1; transform: scale(1.1); } }

    /* ── Extended thinking blocks — matches tool-card design ── */
    .msg-thinking {
      border: 1px solid var(--b-subtle); border-radius: 8px;
      margin: 8px 0; overflow: hidden;
      background: var(--s-subtle); transition: border-color 0.2s;
    }
    .msg-thinking:hover { border-color: var(--b-light); }
    .msg-thinking summary {
      display: flex; align-items: center; gap: 7px;
      padding: 5px 10px; cursor: pointer; user-select: none;
      transition: background 0.15s; list-style: none;
    }
    .msg-thinking summary::-webkit-details-marker { display: none; }
    .msg-thinking summary:hover { background: var(--s-hover); }
    .msg-thinking .msg-thinking-icon {
      width: 20px; height: 20px; display: flex; align-items: center; justify-content: center;
      color: var(--t-primary); background: var(--s-light); border-radius: 5px;
    }
    .msg-thinking .msg-thinking-icon svg { width: 12px; height: 12px; }
    .msg-thinking .msg-thinking-label {
      font-family: 'JetBrains Mono', monospace; color: var(--t-primary);
      font-weight: 600; font-size: 10.5px;
    }
    .msg-thinking .msg-thinking-chevron {
      color: var(--t-faint); font-size: 13px; transition: transform 0.2s; margin-left: auto;
    }
    .msg-thinking[open] .msg-thinking-chevron { transform: rotate(90deg); color: var(--t-secondary); }
    .msg-thinking-content {
      display: none; border-top: 1px solid var(--b-subtle);
      padding: 6px 10px 8px; font-family: 'JetBrains Mono', monospace;
      font-size: 10px; color: var(--t-muted); white-space: pre-wrap;
      word-break: break-word; max-height: 300px; overflow-y: auto;
      line-height: 1.55; margin: 0; background: none;
    }
    .msg-thinking[open] .msg-thinking-content { display: block; }
    .msg-thinking-content::-webkit-scrollbar { width: 2px; }
    .msg-thinking-content::-webkit-scrollbar-thumb { background: rgba(255,255,255,0.1); border-radius: 2px; }

    .cp-messages .session-divider {
      display: flex; align-items: center; gap: 8px;
      padding: 12px 14px; font-size: 9px; color: var(--t-faint);
      font-family: 'JetBrains Mono', monospace; letter-spacing: 0.05em;
    }
    .cp-messages .session-divider::before, .cp-messages .session-divider::after {
      content: ''; flex: 1; height: 1px; background: var(--b-subtle);
    }

    /* ── Bottom area (input + toolbar) ── */
    .cp-bottom {
      flex-shrink: 0;
      border-top: none;
      border-radius: 10px;
      margin: 0 8px 8px 8px;
      background: rgba(22, 22, 26, 0.95);
      padding-bottom: 4px;
      z-index: 2;
      box-shadow: var(--shadow-sm), 0 0 0 1px rgba(255,255,255,0.06);
    }

    .cp-input-area {
      padding: 8px 8px 2px;
      display: flex; gap: 0; align-items: flex-end;
    }

    /* Animated border wrapper — conic gradient border on focus */
    .cp-input-wrap {
      flex: 1; position: relative;
      border-radius: 14px;
      padding: 1px;
      background: rgba(255,255,255,0.05);
      transition: background 0.4s;
      min-width: 0;
    }
    /* ── Spinning border ring (composer focus, a waiting permission card) ──
       A conic gradient turning inside the 1px edge, the mask keeping only the ring. The gradient is a
       square box that turns (rotate, run by the compositor) under the mask, and only while its owner's
       state is on; an animated custom property (the old --cp-border-angle, @property + a conic gradient
       from it) restyled and repainted the owner on the main thread 60 times a second. The ring is a size
       container and the square 142cqmax + 4px, wider than the owner's diagonal at any shape, so what
       the mask shows is the same conic gradient at every angle. Markup: <span class="cp-spin-ring"
       aria-hidden="true"><i></i></span>, the owner's first child. */
    .cp-spin-ring {
      position: absolute; inset: 0;
      padding: 1px;
      overflow: hidden;
      pointer-events: none;
      container-type: size;
      -webkit-mask: linear-gradient(#fff 0 0) content-box, linear-gradient(#fff 0 0);
      -webkit-mask-composite: xor;
      mask: linear-gradient(#fff 0 0) content-box, linear-gradient(#fff 0 0);
      mask-composite: exclude;
      opacity: 0;
      transition: opacity 0.4s;
    }
    .cp-spin-ring > i {
      position: absolute; left: 50%; top: 50%;
      width: calc(142cqmax + 4px);
      aspect-ratio: 1;
      translate: -50% -50%;
    }
    @keyframes cp-spin-ring-turn {
      to { rotate: 360deg; }
    }
    body.ui-interacting .cp-spin-ring > i { animation-play-state: paused !important; }
    /* Reduced motion: the ring holds still where the turn starts (the focus / waiting look stays). */
    @media (prefers-reduced-motion: reduce) {
      .cp-spin-ring > i { animation: none !important; will-change: auto !important; }
    }
    .cp-input-wrap > .cp-spin-ring { border-radius: 14px; }
    .cp-input-wrap > .cp-spin-ring > i {
      background: conic-gradient(
        rgba(212,162,127,0.0) 0%,
        rgba(212,162,127,0.35) 25%,
        rgba(212,162,127,0.10) 50%,
        rgba(212,162,127,0.35) 75%,
        rgba(212,162,127,0.0) 100%
      );
    }
    .cp-input-wrap:focus-within > .cp-spin-ring { opacity: 1; }
    .cp-input-wrap:focus-within > .cp-spin-ring > i {
      animation: cp-spin-ring-turn 3s linear infinite;
      will-change: rotate;
    }
    .cp-input-wrap:focus-within {
      background: rgba(212,162,127,0.03);
      box-shadow: 0 0 20px rgba(212,162,127,0.04), 0 0 60px rgba(212,162,127,0.015);
    }
    @keyframes cp-perm-glow {
      0%, 100% { box-shadow: 0 0 16px rgba(245,180,60,0.08), 0 0 40px rgba(245,180,60,0.04); }
      50% { box-shadow: 0 0 20px rgba(245,180,60,0.14), 0 0 50px rgba(245,180,60,0.07); }
    }

    .cp-input-inner {
      display: flex; align-items: flex-end;
      background: rgba(12,12,16,0.9);
      border-radius: 13px;
      padding: 5px 5px 5px 14px;
      gap: 4px;
      position: relative;
    }
    .cp-input-wrap .cp-image-preview:not(:empty) + .cp-input-inner {
      border-radius: 0 0 13px 13px;
    }

    .cp-input {
      flex: 1; background: transparent; border: none;
      color: var(--t-bright); font-size: 13px;
      font-family: 'Inter', -apple-system, sans-serif; padding: 6px 0;
      resize: none; outline: none; line-height: 1.5;
      max-height: 180px;
      overflow-y: auto;
      overflow-wrap: break-word;
      word-break: break-word;
      scrollbar-width: thin;
      scrollbar-color: transparent transparent;
      transition: scrollbar-color 0.3s;
    }
    .cp-input:hover, .cp-input:focus {
      scrollbar-color: rgba(255,255,255,0.08) transparent;
    }
    .cp-input::-webkit-scrollbar { width: 4px; }
    .cp-input::-webkit-scrollbar-track { background: transparent; }
    .cp-input::-webkit-scrollbar-thumb { background: transparent; border-radius: 4px; }
    .cp-input:hover::-webkit-scrollbar-thumb, .cp-input:focus::-webkit-scrollbar-thumb { background: rgba(255,255,255,0.1); }
    .cp-input::-webkit-scrollbar-thumb:hover { background: rgba(255,255,255,0.18); }
    .cp-input.scrollable {
      -webkit-mask-image: linear-gradient(to bottom, transparent 0px, black 6px, black calc(100% - 10px), transparent 100%);
      mask-image: linear-gradient(to bottom, transparent 0px, black 6px, black calc(100% - 10px), transparent 100%);
    }
    .cp-input::selection { background: rgba(212,162,127,0.3); color: inherit; }
    .cp-input::placeholder { color: rgba(255,255,255,0.16); transition: color 0.3s; }
    .cp-input:focus::placeholder { color: rgba(255,255,255,0.22); }

    /* ── Send button — flat square, sweep fill on enable ── */
    .cp-send {
      background: transparent;
      border: 1px solid rgba(255,255,255,0.06);
      border-radius: 8px;
      color: rgba(255,255,255,0.15); width: 28px; height: 28px;
      display: flex; align-items: center; justify-content: center;
      cursor: pointer; flex-shrink: 0;
      transition: all 0.25s cubic-bezier(0.22, 0.68, 0, 1.2);
      position: sticky; bottom: 3px; align-self: flex-end;
      overflow: hidden;
    }
    .cp-send::before {
      content: '';
      position: absolute; inset: 0;
      background: linear-gradient(135deg, rgba(212,162,127,0.14), rgba(212,162,127,0.04));
      border-radius: 7px;
      transform: scaleX(0);
      transform-origin: left;
      transition: transform 0.3s cubic-bezier(0.22, 0.68, 0, 1.2);
    }
    .cp-send:not(:disabled)::before {
      transform: scaleX(1);
    }
    .cp-send:not(:disabled) {
      color: rgba(235,210,190,0.9);
      border-color: rgba(212,162,127,0.2);
    }
    .cp-send:hover:not(:disabled) {
      border-color: rgba(212,162,127,0.35);
      color: rgba(245,225,210,0.98);
      box-shadow: 0 0 12px rgba(212,162,127,0.1);
      transform: translateY(-1px);
    }
    .cp-send:hover:not(:disabled)::before {
      background: linear-gradient(135deg, rgba(212,162,127,0.24), rgba(212,162,127,0.08));
    }
    .cp-send:active:not(:disabled) {
      transform: translateY(0px) scale(0.95);
      transition-duration: 0.08s;
    }
    .cp-send:disabled { opacity: 0.4; cursor: default; }
    .cp-send.abort {
      border-color: rgba(255,70,70,0.2);
      color: rgba(255,100,100,0.85);
    }
    .cp-send.abort::before {
      transform: scaleX(1);
      background: linear-gradient(135deg, rgba(255,70,70,0.15), rgba(255,50,50,0.05));
      animation: cp-abort-sweep 2s ease-in-out infinite;
    }
    .cp-send.abort:hover {
      color: #ff6666;
      border-color: rgba(255,70,70,0.35);
      box-shadow: 0 0 12px rgba(255,70,70,0.12);
      transform: translateY(-1px);
    }
    .cp-send.abort:active {
      transform: translateY(0px) scale(0.95);
    }
    @keyframes cp-abort-sweep {
      0%, 100% { opacity: 0.6; }
      50% { opacity: 1; }
    }
    .cp-send svg { width: 12px; height: 12px; position: relative; z-index: 1; }

    /* ── Mic button — push-to-talk, matches send button style ── */
    .cp-mic {
      background: transparent;
      border: 1px solid rgba(255,255,255,0.06);
      border-radius: 8px;
      color: rgba(255,255,255,0.25);
      width: 28px; height: 28px;
      display: flex; align-items: center; justify-content: center;
      cursor: pointer; flex-shrink: 0;
      transition: all 0.25s cubic-bezier(0.22, 0.68, 0, 1.2);
      position: sticky; bottom: 3px; align-self: flex-end;
      overflow: hidden;
    }
    .cp-mic:hover {
      color: rgba(255,255,255,0.6);
      border-color: rgba(255,255,255,0.15);
      box-shadow: 0 0 8px rgba(255,255,255,0.04);
      transform: translateY(-1px);
    }
    .cp-mic:active {
      transform: translateY(0px) scale(0.95);
      transition-duration: 0.08s;
    }
    .cp-mic svg { width: 13px; height: 13px; position: relative; z-index: 1; }
    .cp-mic.recording {
      color: rgba(255,160,60,0.95);
      border-color: rgba(255,140,40,0.35);
      box-shadow: 0 0 12px rgba(255,140,40,0.15);
      animation: cp-mic-pulse 1.5s ease-in-out infinite;
    }
    .cp-mic.recording:hover {
      color: #ffaa44;
      border-color: rgba(255,140,40,0.5);
      box-shadow: 0 0 16px rgba(255,140,40,0.2);
    }
    @keyframes cp-mic-pulse {
      0%, 100% { box-shadow: 0 0 8px rgba(255,140,40,0.1); }
      50% { box-shadow: 0 0 16px rgba(255,140,40,0.25); }
    }
    .cp-mic.unsupported { display: none; }

    .cp-send.btw {
      border-color: rgba(100,180,255,0.3);
      color: rgba(120,180,255,0.9);
    }
    .cp-send.btw::before {
      transform: scaleX(1);
      background: linear-gradient(135deg, rgba(100,180,255,0.15), rgba(80,140,255,0.05));
    }
    .cp-send.btw:hover {
      color: #78b4ff;
      border-color: rgba(100,180,255,0.45);
      box-shadow: 0 0 12px rgba(100,180,255,0.12);
    }

    /* ── Attach button ── */
    .cp-attach {
      background: none; border: none; cursor: pointer; padding: 2px 4px;
      color: rgba(255,255,255,0.2); position: relative; display: flex; align-items: center;
      flex-shrink: 0; transition: color 0.2s, transform 0.25s;
    }
    .cp-attach:hover { color: rgba(255,255,255,0.55); transform: translateY(-1px); }
    .cp-attach:active { transform: translateY(0px) scale(0.92); }
    .cp-attach-badge {
      position: absolute; top: -2px; right: -4px;
      background: #c8a050; color: #000; border-radius: 50%;
      font-size: 8px; width: 12px; height: 12px;
      display: flex; align-items: center; justify-content: center;
      font-weight: 700;
    }
    .cp-attach-badge[hidden] { display: none; }

    .file-link {
      color: #6ea8d8; text-decoration: none;
      border-bottom: 1px dotted rgba(110, 168, 216, 0.3);
      cursor: pointer;
    }
    .file-link:hover { text-decoration: underline; }

    /* ── Bottom toolbar — status bar style ── */
    .cp-toolbar {
      display: flex; align-items: center;
      flex-wrap: nowrap;
      gap: 0;
      padding: 4px 10px 2px;
      flex-shrink: 0;
    }
    .cp-toolbar-left { display: flex; align-items: center; gap: 6px; flex: 1; min-width: 0; }
    .cp-toolbar-right { display: flex; align-items: center; gap: 2px; flex-shrink: 0; }

    .cp-brand {
      height: 16px; width: auto; opacity: 0.6; flex-shrink: 0;
      color: #D4A27F;
      cursor: pointer;
      transition: opacity 0.15s;
    }
    .cp-brand:hover { opacity: 1; }

    .cp-dropdown {
      position: relative;
      display: flex; align-items: center; gap: 2px;
      background: transparent;
      border: none;
      border-radius: 4px;
      padding: 3px 5px;
      cursor: pointer; user-select: none;
      max-width: 90px;
      flex-shrink: 1; min-width: 0;
      transition: background 0.15s;
    }
    .cp-dropdown:hover { background: rgba(255,255,255,0.04); }
    .cp-dropdown.open { background: rgba(255,255,255,0.06); }
    .cp-dropdown-sm { max-width: 72px; }
    .cp-dd-label {
      font-size: 9.5px; font-family: 'JetBrains Mono', monospace;
      color: rgba(255,255,255,0.3);
      overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex: 1; min-width: 0;
    }
    .cp-dropdown.has-value .cp-dd-label { color: rgba(255,255,255,0.5); }
    .cp-dd-arrow {
      font-size: 7px; color: rgba(255,255,255,0.15); flex-shrink: 0;
      transition: transform 0.2s, color 0.2s;
    }
    .cp-dropdown:hover .cp-dd-arrow { color: rgba(255,255,255,0.3); }
    .cp-dropdown.open .cp-dd-arrow { transform: rotate(180deg); color: rgba(255,255,255,0.4); }
    .cp-dd-menu {
      display: none;
      position: absolute; bottom: calc(100% + 4px);
      left: auto; right: 0;
      min-width: 200px; max-width: 320px;
      max-height: 260px;
      overflow-y: auto; overflow-x: hidden;
      background: rgba(22,22,26,0.98);
      border: 1px solid rgba(255,255,255,0.08);
      border-radius: 8px;
      padding: 4px;
      z-index: 300;
      box-shadow: 0 8px 32px rgba(0,0,0,0.4);
    }
    .cp-dropdown.open .cp-dd-menu { display: block; }
    .cp-dd-item {
      padding: 6px 10px;
      font-size: 11px; font-family: 'JetBrains Mono', monospace;
      color: rgba(255,255,255,0.65);
      border-radius: 5px; cursor: pointer;
      overflow: hidden;
      display: flex; align-items: center;
      transition: background 0.1s;
    }
    .cp-dd-item:hover { background: rgba(255,255,255,0.07); }
    .cp-dd-item.selected { color: rgba(232,224,220,0.95); background: rgba(232,224,220,0.08); }
    .cp-dd-model-item { display: flex; align-items: center; gap: 6px; }
    .cp-dd-model-label { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
    .cp-dd-model-star {
      flex-shrink: 0; font-size: 9px; color: rgba(255,255,255,0.12);
      cursor: pointer; transition: color 0.15s, transform 0.15s;
      line-height: 1;
    }
    .cp-dd-model-star:hover { color: rgba(255,200,60,0.6); transform: scale(1.3); }
    .cp-dd-model-star.is-default { color: rgba(255,200,60,0.85); }
    .cp-dd-model-star.is-default:hover { color: rgba(255,200,60,1); }

    .cp-cost {
      font-size: 9px; font-family: 'JetBrains Mono', monospace;
      color: var(--t-muted); padding: 2px 6px;
      white-space: nowrap; flex-shrink: 0;
      transition: color 0.2s;
    }
    .cp-cost:hover { color: var(--t-secondary); }
    .cp-cost.flash { color: var(--t-primary); }

    .cp-btn {
      background: none; border: 1px solid var(--b-subtle); color: var(--t-faint);
      cursor: pointer; font-size: 12px; font-weight: 700;
      width: 20px; height: 20px; border-radius: 5px;
      display: flex; align-items: center; justify-content: center;
      flex-shrink: 0;
      transition: all 0.2s;
    }
    .cp-btn:hover { color: var(--t-primary); border-color: var(--b-hover); background: var(--s-hover); }

    /* Header button styles moved to .cp-header-btn */

    /* ── Image preview strip (inside input wrap) ── */
    .cp-image-preview {
      display: flex; flex-wrap: nowrap; gap: 6px; padding: 8px 12px 6px;
      overflow-x: auto; flex-shrink: 0;
      background: rgba(12,12,16,0.9);
      border-radius: 13px 13px 0 0;
      border-bottom: 1px solid rgba(255,255,255,0.04);
      scrollbar-width: thin;
      scrollbar-color: rgba(255,255,255,0.1) transparent;
    }
    .cp-image-preview::-webkit-scrollbar { height: 4px; }
    .cp-image-preview::-webkit-scrollbar-track { background: transparent; }
    .cp-image-preview::-webkit-scrollbar-thumb { background: rgba(255,255,255,0.1); border-radius: 2px; }
    .cp-image-preview:empty { display: none; border-bottom: none; }
    .cp-thumb {
      position: relative; flex-shrink: 0;
      border-radius: 8px; overflow: hidden;
      border: 1px solid rgba(255,255,255,0.08);
    }
    .cp-thumb img {
      height: 48px; width: auto; max-width: 80px;
      object-fit: contain; display: block;
    }
    .cp-thumb-x {
      position: absolute; top: 1px; right: 1px;
      background: rgba(0,0,0,0.7); border: none; color: rgba(255,255,255,0.7);
      width: 14px; height: 14px; border-radius: 50%;
      font-size: 10px; line-height: 1; cursor: pointer;
      display: flex; align-items: center; justify-content: center;
      opacity: 0; transition: opacity 0.15s;
    }
    .cp-thumb:hover .cp-thumb-x { opacity: 1; }
    .cp-thumb-x:hover { background: rgba(255,60,60,0.8); color: #fff; }

    /* ── File attachment chips ── */
    .cp-file-chip {
      display: flex; align-items: center; gap: 4px;
      background: rgba(255,255,255,0.04);
      border: 1px solid rgba(255,255,255,0.06);
      border-radius: 8px; padding: 3px 6px 3px 8px;
      flex-shrink: 0;
      transition: background 0.15s, border-color 0.15s;
    }
    .cp-file-chip:hover {
      background: rgba(255,255,255,0.06);
      border-color: rgba(255,255,255,0.1);
    }
    .cp-file-chip-name {
      font-size: 10px; font-family: 'JetBrains Mono', monospace;
      color: rgba(255,255,255,0.5); white-space: nowrap;
    }
    .cp-file-chip-x {
      background: none; border: none; color: rgba(255,255,255,0.2);
      cursor: pointer; font-size: 12px; line-height: 1; padding: 0 1px;
      transition: color 0.15s;
    }
    .cp-file-chip-x:hover { color: rgba(255,60,60,0.8); }

    /* ── Slash command hints ── */
    .cp-slash-hints {
      display: none;
      position: absolute; bottom: calc(100% + 4px); left: 0; right: 0;
      background: rgba(12,12,14,0.98);
      backdrop-filter: blur(20px);
      border: 1px solid rgba(255,255,255,0.08);
      border-radius: 10px; padding: 4px;
      z-index: 310; max-height: 320px; overflow-y: auto;
      overscroll-behavior: contain;
      box-shadow: var(--shadow-lg);
    }
    .cp-slash-hints.open { display: block; }
    .cp-slash-item {
      padding: 6px 10px; border-radius: 6px; cursor: pointer;
      transition: background 0.12s;
    }
    .cp-slash-item:hover, .cp-slash-item.active { background: rgba(255,255,255,0.06); }
    .cp-slash-name {
      font-size: 11px; font-family: 'JetBrains Mono', monospace;
      color: rgba(255,255,255,0.7); font-weight: 600;
    }
    .cp-slash-desc {
      font-size: 9.5px; color: rgba(255,255,255,0.3);
      white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
    }

    /* ── Info cards (slash command output, diagnostics, hook feedback) ── */
    .cp-messages .msg-info-card {
      padding: 4px 14px;
    }
    .cp-messages .cp-info-body {
      background: rgba(20,20,24,0.65);
      border: 1px solid rgba(255,255,255,0.06);
      border-left: 3px solid rgba(140,160,200,0.45);
      border-radius: 8px;
      padding: 8px 12px;
      font-size: 11px;
      color: var(--t-primary);
    }
    .cp-messages .msg-info-card.cp-info-help .cp-info-body { border-left-color: rgba(255,195,0,0.5); }
    .cp-messages .msg-info-card.cp-info-doctor .cp-info-body { border-left-color: rgba(100,220,140,0.5); }
    .cp-messages .msg-info-card.cp-info-warn .cp-info-body { border-left-color: rgba(255,120,80,0.5); }
    .cp-messages .cp-info-title {
      font-size: 10.5px; font-weight: 700; letter-spacing: 0.08em;
      color: var(--t-bright); text-transform: uppercase;
      margin-bottom: 6px; font-family: 'JetBrains Mono', monospace;
    }
    .cp-messages .cp-info-content { white-space: pre-wrap; font-family: 'Inter', -apple-system, sans-serif; }
    .cp-messages .cp-info-row {
      display: flex; align-items: baseline; gap: 10px;
      padding: 2px 0; font-size: 11px; color: var(--t-primary);
      border-bottom: 1px dashed rgba(255,255,255,0.04);
    }
    .cp-messages .cp-info-row:last-child { border-bottom: none; }
    .cp-messages .cp-info-row.muted { color: var(--t-faint); font-size: 10.5px; }
    .cp-messages .cp-info-row code { background: rgba(255,255,255,0.05); padding: 1px 5px; border-radius: 3px; font-size: 0.9em; }
    .cp-messages .cp-doctor-k { color: var(--t-secondary); min-width: 120px; font-family: 'JetBrains Mono', monospace; font-size: 10px; }
    .cp-messages .cp-doctor-v { color: var(--t-bright); font-family: 'JetBrains Mono', monospace; font-size: 10px; }
    .cp-messages .cp-info-ok { color: rgba(100,220,140,0.9); }
    .cp-messages .cp-info-warn { color: rgba(255,180,80,0.9); }
    .cp-messages .cp-help-section-label {
      font-size: 9px; color: var(--t-faint); text-transform: uppercase; letter-spacing: 0.12em;
      font-family: 'JetBrains Mono', monospace; font-weight: 700;
      margin: 8px 0 2px; padding-top: 4px; border-top: 1px solid rgba(255,255,255,0.04);
    }
    .cp-messages .cp-help-row {
      display: flex; align-items: baseline; gap: 10px; padding: 2px 0;
      font-size: 10.5px;
    }
    .cp-messages .cp-help-cmd {
      font-family: 'JetBrains Mono', monospace; color: rgba(255,210,100,0.85);
      min-width: 100px; font-size: 10px;
    }
    .cp-messages .cp-help-desc { color: var(--t-secondary); flex: 1; font-size: 10.5px; }

    /* ── Reverse-search modal ── */
    .cp-rsearch {
      position: absolute; inset: 0; z-index: 500;
      background: rgba(0,0,0,0.55);
      display: flex; align-items: center; justify-content: center;
      padding: 20px;
    }
    .cp-rsearch-inner {
      width: 100%; max-width: 520px;
      background: rgba(16,16,18,0.98);
      border: 1px solid rgba(255,255,255,0.08);
      border-radius: 10px; padding: 8px;
      box-shadow: 0 24px 48px rgba(0,0,0,0.5);
    }
    .cp-rsearch-header {
      font-size: 9.5px; color: var(--t-faint); text-transform: uppercase;
      letter-spacing: 0.1em; padding: 4px 6px 6px; font-family: 'JetBrains Mono', monospace;
    }
    .cp-rsearch-input {
      width: 100%; background: rgba(255,255,255,0.04);
      border: 1px solid rgba(255,255,255,0.1); border-radius: 6px;
      color: var(--t-bright); padding: 6px 10px; font-size: 12px;
      font-family: 'JetBrains Mono', monospace; outline: none;
    }
    .cp-rsearch-input:focus { border-color: rgba(255,195,0,0.4); }
    .cp-rsearch-results { margin-top: 6px; max-height: 260px; overflow-y: auto; }
    .cp-rsearch-row {
      padding: 5px 8px; border-radius: 5px; font-size: 11px;
      font-family: 'JetBrains Mono', monospace; color: var(--t-primary);
      cursor: pointer; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
    }
    .cp-rsearch-row.active, .cp-rsearch-row:hover { background: rgba(255,255,255,0.07); color: var(--t-bright); }
    .cp-rsearch-empty { padding: 12px; text-align: center; color: var(--t-faint); font-size: 11px; }

    /* ── TODO slide-out dock (sibling surface, matches panel glass aesthetic) ── */
    .cp-todo-dock {
      position: absolute; bottom: 0; right: calc(100% + 6px);
      display: flex; flex-direction: row-reverse; align-items: flex-end;
      z-index: 20; pointer-events: none;
      max-height: 100%;
    }
    .cp-todo-tag {
      pointer-events: auto;
      display: flex; flex-direction: column; align-items: center; gap: 5px;
      padding: 9px 6px;
      background: rgba(18, 18, 20, 0.92);
      backdrop-filter: blur(60px) saturate(1.5);
      -webkit-backdrop-filter: blur(60px) saturate(1.5);
      border: 0.5px solid rgba(255,255,255,0.06);
      border-radius: 10px;
      color: rgba(255,210,60,0.78);
      cursor: pointer; font-family: 'JetBrains Mono', monospace;
      box-shadow:
        0 0 0 0.5px rgba(0,0,0,0.3),
        0 1px 2px rgba(0,0,0,0.15),
        0 4px 8px rgba(0,0,0,0.12),
        0 12px 24px rgba(0,0,0,0.14);
      transition: background 0.15s, border-color 0.15s, color 0.15s;
    }
    .cp-todo-tag:hover { background: rgba(28, 26, 22, 0.94); border-color: rgba(255,195,0,0.22); color: rgba(255,210,60,0.95); }
    .cp-todo-tag-ic { font-size: 13px; line-height: 1; }
    .cp-todo-tag-count { font-size: 9.5px; writing-mode: vertical-rl; transform: rotate(180deg); letter-spacing: 0.04em; opacity: 0.85; }
    .cp-todo-tag-pulse {
      width: 5px; height: 5px; border-radius: 50%;
      background: rgba(100,160,255,0.95);
      box-shadow: 0 0 6px rgba(100,160,255,0.7);
      animation: cp-todo-pulse 1.4s ease-in-out infinite;
    }
    @keyframes cp-todo-pulse { 0%,100% { opacity: 0.4; } 50% { opacity: 1; } }

    .cp-todo-drawer {
      pointer-events: auto;
      width: 0; opacity: 0; overflow: hidden;
      background: rgba(18, 18, 20, 0.92);
      backdrop-filter: none;
      -webkit-backdrop-filter: none;
      border: 0.5px solid rgba(255,255,255,0.06);
      border-radius: 14px;
      box-shadow:
        0 0 0 0.5px rgba(0,0,0,0.3),
        0 1px 2px rgba(0,0,0,0.15),
        0 4px 8px rgba(0,0,0,0.12),
        0 12px 24px rgba(0,0,0,0.14),
        0 32px 64px rgba(0,0,0,0.18);
      display: flex; flex-direction: column;
      transition: width 0.22s cubic-bezier(0.2,0,0.2,1), opacity 0.18s;
      max-height: 100%;
    }
    .cp-todo-dock.is-open .cp-todo-drawer {
      width: 260px; opacity: 1;
      backdrop-filter: blur(60px) saturate(1.5);
      -webkit-backdrop-filter: blur(60px) saturate(1.5);
    }
    .cp-todo-dock.is-open .cp-todo-tag { display: none; }

    .cp-todo-drawer .cp-todo-head {
      display: flex; align-items: center; gap: 8px;
      padding: 10px 12px 8px;
      background: transparent;
      border-bottom: 0.5px solid rgba(255,255,255,0.04);
    }
    .cp-todo-drawer .cp-todo-title { font-size: 10px; font-weight: 600; color: rgba(255,210,60,0.78); letter-spacing: 0.12em; text-transform: uppercase; }
    .cp-todo-drawer .cp-todo-count { font-size: 10px; color: var(--t-faint); font-family: 'JetBrains Mono', monospace; opacity: 0.7; }
    .cp-todo-drawer .cp-todo-hide {
      margin-left: auto; background: none; border: none;
      color: var(--t-faint); cursor: pointer;
      font-size: 15px; line-height: 1; padding: 2px 5px;
      border-radius: 4px;
      transition: background 0.12s, color 0.12s;
    }
    .cp-todo-drawer .cp-todo-hide:hover { color: var(--t-bright); background: rgba(255,255,255,0.06); }
    .cp-todo-drawer .cp-todo-list { padding: 6px 4px; overflow-y: auto; max-height: 260px; }
    .cp-todo-drawer .cp-todo-item {
      display: flex; gap: 8px; padding: 5px 10px; font-size: 11.5px;
      align-items: baseline; border-radius: 6px;
    }
    .cp-todo-drawer .cp-todo-ic { width: 12px; flex-shrink: 0; font-family: 'JetBrains Mono', monospace; }
    .cp-todo-drawer .cp-todo-txt { flex: 1; line-height: 1.45; }
    .cp-todo-drawer .cp-todo-pend .cp-todo-ic { color: var(--t-faint); }
    .cp-todo-drawer .cp-todo-pend .cp-todo-txt { color: var(--t-secondary); }
    .cp-todo-drawer .cp-todo-prog { background: rgba(100,160,255,0.06); }
    .cp-todo-drawer .cp-todo-prog .cp-todo-ic { color: rgba(100,160,255,0.9); }
    .cp-todo-drawer .cp-todo-prog .cp-todo-txt { color: var(--t-bright); font-weight: 500; }
    .cp-todo-drawer .cp-todo-done .cp-todo-ic { color: rgba(100,220,140,0.75); }
    .cp-todo-drawer .cp-todo-done .cp-todo-txt { color: var(--t-faint); text-decoration: line-through; text-decoration-color: rgba(255,255,255,0.2); }
    .cp-todo-drawer .cp-todo-foot {
      padding: 8px 12px; font-size: 10px;
      background: rgba(255,255,255,0.02);
      color: var(--t-secondary);
      border-top: 0.5px solid rgba(255,255,255,0.04);
      font-family: 'JetBrains Mono', monospace;
      border-radius: 0 0 14px 14px;
    }

    /* ── Hook event activity strip ── */
    .cp-hook-strip {
      flex-shrink: 0; padding: 4px 10px; gap: 8px;
      display: flex; align-items: center; overflow-x: auto;
      background: rgba(0,0,0,0.25); border-top: 1px solid rgba(255,255,255,0.04);
      font-family: 'JetBrains Mono', monospace;
      scrollbar-width: thin;
    }
    .cp-hook-strip-title {
      font-size: 8.5px; text-transform: uppercase; letter-spacing: 0.1em;
      color: var(--t-faint); flex-shrink: 0;
    }
    .cp-hook-ev {
      display: inline-flex; align-items: center; gap: 4px;
      padding: 2px 6px; border-radius: 4px;
      background: rgba(255,255,255,0.04); font-size: 9.5px;
      color: var(--t-secondary); white-space: nowrap; flex-shrink: 0;
    }
    .cp-hook-dot { width: 5px; height: 5px; border-radius: 50%; background: rgba(100,180,255,0.7); }
    .cp-hook-name { color: var(--t-bright); font-weight: 600; }
    .cp-hook-detail { color: var(--t-faint); font-size: 9px; }

    /* ── Diff rendering (highlight +/- lines inside <pre><code class="language-diff">) ── */
    .cp-messages pre code.language-diff,
    .cp-messages pre code.lang-diff,
    .cp-messages pre code[class*="diff"] {
      display: block; white-space: pre;
    }
    /* A diff block, as addCopyButtons() found it (data-diff-wrapped, set once). Not :has(code[class*="diff"]): a
       class test inside :has() re-checked the page on every class change anywhere (css-has-performance test). */
    .cp-messages pre:has(code[data-diff-wrapped]) {
      background: rgba(0,0,0,0.4);
      border-color: rgba(140,160,200,0.15);
    }
    /* Highlight lines by first character using :has selector */
    .cp-messages pre code[class*="diff"] { counter-reset: line; }
    .cp-messages .cp-diff-add { display: inline-block; width: 100%; background: rgba(100,220,140,0.10); color: rgba(180,240,190,0.95); padding: 0 2px; border-left: 2px solid rgba(100,220,140,0.5); }
    .cp-messages .cp-diff-del { display: inline-block; width: 100%; background: rgba(255,100,80,0.08); color: rgba(255,180,160,0.95); padding: 0 2px; border-left: 2px solid rgba(255,100,80,0.5); }
    .cp-messages .cp-diff-hunk { color: rgba(100,180,255,0.8); font-weight: 600; }
    .cp-messages .cp-diff-file { color: rgba(255,210,60,0.85); font-weight: 600; }

    /* ── MCP collapse markers ── */
    .tool-mcp-badge {
      border: none; cursor: pointer; line-height: 1.4;
      margin-left: 6px; padding: 1px 6px; border-radius: 4px;
      background: rgba(255,195,0,0.14); color: rgba(255,210,60,0.9);
      font-size: 9px; font-family: 'JetBrains Mono', monospace; font-weight: 600;
    }
    .tool-card.cp-mcp-collapsed { display: none; }

    /* ── View modes (Ctrl+O) ── */
    .cp-messages.cp-view-transcript .msg-body { font-family: 'JetBrains Mono', monospace; font-size: 10.5px; }
    .cp-messages.cp-view-focus .msg { display: none; }
    .cp-messages.cp-view-focus .msg:nth-last-child(-n+3) { display: flex; }
    .cp-messages.cp-view-focus .msg-info-card { display: block; }

    /* ── Drag-drop overlay ── */
    .cp-drop-overlay {
      position: absolute; inset: 0; z-index: 400;
      background: rgba(100,160,255,0.06);
      border: 2px dashed rgba(100,160,255,0.3);
      border-radius: inherit;
      display: flex; align-items: center; justify-content: center;
      color: rgba(100,160,255,0.5); font-size: 12px;
      font-family: 'JetBrains Mono', monospace;
      pointer-events: none;
    }

    /* ── Tool result images ── */
    .tool-result-content img {
      max-width: 100%; max-height: 300px; width: auto; height: auto; object-fit: contain;
      border-radius: 6px; margin: 4px 0; display: block;
    }

    /* ── Session selector header ── */
    .cp-header {
      position: relative;
      padding: 10px 10px 10px 14px;
      border-bottom: none;
      border-radius: 10px;
      margin: 8px 8px 0 8px;
      flex-shrink: 0;
      display: flex; align-items: center;
      background: rgba(22, 22, 26, 0.95);
      z-index: 3;
      box-shadow: var(--shadow-sm), 0 0 0 1px rgba(255,255,255,0.06);
      /* A query container measured in controls: 1em is one header button (24px docked, the
         window's control size when detached, which follows the font scale), so the thresholds
         below hold at any scale. Nothing in the row inherits it; the session menu takes the
         panel's back. */
      container: cp-header / inline-size;
      font-size: 24px;
    }
    .sp-sidepanel.sp-floating > .cp-header { font-size: var(--fw-header-control-size); }
    .cp-header > .cp-session-menu { font-size: 1rem; }
    .cp-header-actions {
      display: flex; align-items: center; gap: 3px; margin-left: auto; flex-shrink: 0;
    }
    /* The header buttons never shrink. The account menu's trigger (account-menu.js) is the one
       piece of the actions that gives way, once the session name is at its readable 88px, down to
       its compact 64px, and truncates. */
    .cp-header-actions > * { flex-shrink: 0; }
    .cp-header-actions:has(> .acct-menu-trigger) { flex-shrink: 1; min-width: 0; }
    .cp-header-actions > .acct-menu-trigger { flex-shrink: 1; }
    /* Narrow headers, in order: the trigger stays at its compact 64px and the name goes from 88px
       down to its caret; then the trigger is hidden. Room counted in controls (em) plus px: docked,
       the pencil and six buttons are 7em with 21px of gaps; detached, the move handle makes 8em,
       the window's 6px gaps 39px, the name's floor is 1em. Thresholds: name + 64px trigger + that row. */
    @container cp-header (width < calc(7em + 173px)) {
      .claude-panel:not(.sp-floating) > .cp-header .cp-session-btn { flex: 1 1 0; }
      .claude-panel:not(.sp-floating) > .cp-header > .cp-header-actions { flex-shrink: 0; }
      .claude-panel:not(.sp-floating) > .cp-header .acct-menu-trigger { flex: 0 0 64px; width: 64px; }
    }
    @container cp-header (width < calc(7em + 117px)) {
      .claude-panel:not(.sp-floating) > .cp-header .acct-menu-trigger { display: none; }
    }
    @container cp-header (width < calc(8em + 191px)) {
      .claude-panel.sp-floating > .cp-header .cp-session-btn { flex: 1 1 0; }
      .claude-panel.sp-floating > .cp-header > .cp-header-actions { flex-shrink: 0; }
      .claude-panel.sp-floating > .cp-header .acct-menu-trigger { flex: 0 0 64px; width: 64px; }
    }
    @container cp-header (width < calc(9em + 103px)) {
      .claude-panel.sp-floating > .cp-header .acct-menu-trigger { display: none; }
    }
    .cp-header-btn {
      display: flex; align-items: center; justify-content: center;
      width: 24px; height: 24px; border-radius: 7px;
      border: none; background: rgba(255,255,255,0.04);
      color: rgba(255,255,255,0.4); cursor: pointer;
      transition: all 0.18s cubic-bezier(0.16, 1, 0.3, 1); position: relative;
      -webkit-tap-highlight-color: transparent;
      touch-action: manipulation;
    }
    .cp-header-btn:hover { background: rgba(255,255,255,0.08); color: rgba(255,255,255,0.75); transform: scale(1.05); }
    .cp-header-btn:active { transform: scale(0.92); transition-duration: 0.06s; }
    .cp-header-btn svg { width: 12px; height: 12px; stroke: currentColor; fill: none; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; pointer-events: none; }
    .cp-header-btn.cp-new-btn:hover { color: rgba(110,181,255,0.95); background: rgba(110,181,255,0.14); }
    /* Background tasks toggle: a square like its neighbours; the view's count sits on its corner while tasks run
       (bg-tasks-view.js, corner form), ringed in the header's background. */
    .cp-header-btn.cp-bg-btn[hidden] { display: none; }
    .cp-header-btn.cp-bg-btn { --sbt-badge-ring: rgb(22, 22, 26); }
    .cp-header-btn.cp-bg-btn.active { color: var(--accent-gold); background: var(--accent-gold-bg); }
    .cp-header-btn.cp-minimize-btn:hover { color: rgba(255,200,50,0.95); background: rgba(255,200,50,0.14); }
    .cp-header-btn.cp-close-btn:hover { color: rgba(255,82,82,0.95); background: rgba(255,82,82,0.14); }
    .cp-header-btn.cp-close-btn svg { stroke-width: 2.5; }
    .cp-header-btn.cp-slide-btn:hover { color: rgba(255,255,255,0.75); background: rgba(255,255,255,0.08); }
    .cp-header-btn.cp-slide-btn svg { stroke-width: 2.5; }
    .cp-session-btn {
      background: rgba(255,255,255,0.03); border: none;
      display: flex; align-items: center; gap: 5px;
      color: rgba(255,255,255,0.55);
      font-size: 11px; font-family: 'JetBrains Mono', monospace;
      cursor: pointer; padding: 5px 10px; border-radius: 8px 0 0 8px;
      transition: background 0.15s, color 0.15s;
      /* The session name keeps a readable 88px (about 8 characters, or its own width if shorter)
         and gives way first above that: it grows only into the room the pencil and the actions
         leave, so a long name never pushes them. Narrower, the container queries above let it go
         down to 32px (the caret). */
      flex: 1 0 88px; min-width: 32px; max-width: max-content; overflow: hidden;
    }
    .cp-session-btn:hover { background: rgba(255,255,255,0.06); color: rgba(255,255,255,0.75); }
    .cp-session-btn .cp-session-label {
      min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
    }
    .cp-session-btn .cp-dd-arrow {
      flex-shrink: 0; font-size: 9px; padding: 4px 6px; margin: -4px -6px -4px 0;
      border-radius: 0 6px 6px 0; cursor: pointer;
      transition: background 0.15s, color 0.2s, transform 0.2s;
    }
    .cp-session-btn .cp-dd-arrow:hover { background: rgba(255,255,255,0.08); color: rgba(255,255,255,0.5); }
    .cp-header-rename-btn {
      display: flex; align-items: center; justify-content: center;
      width: 24px; align-self: stretch; border-radius: 0 8px 8px 0;
      border: none; border-left: 1px solid rgba(255,255,255,0.06);
      background: rgba(255,255,255,0.03);
      color: rgba(255,255,255,0.4); cursor: pointer;
      transition: all 0.18s cubic-bezier(0.16, 1, 0.3, 1); position: relative;
      -webkit-tap-highlight-color: transparent;
      touch-action: manipulation;
      flex-shrink: 0;
      margin-right: 3px; /* the actions' own gap, kept when the name fills the row */
    }
    .cp-header-rename-btn:hover { color: rgba(100,160,255,0.95); background: rgba(100,160,255,0.14); }
    .cp-header-rename-btn:active { transform: scale(0.92); transition-duration: 0.06s; }
    .cp-header-rename-btn svg { width: 12px; height: 12px; stroke: currentColor; fill: none; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; pointer-events: none; }
    .cp-project-bar {
      display: flex; align-items: center; gap: 4px;
      padding: 4px 10px 0;
      flex-shrink: 0;
    }
    .cp-bar-actions {
      display: flex; align-items: center; gap: 2px;
      margin-left: auto;
    }
    .cp-bar-action {
      display: flex; align-items: center; justify-content: center;
      width: 22px; height: 22px;
      background: none; border: none; border-radius: 5px;
      color: rgba(255,255,255,0.3);
      cursor: pointer; transition: all 0.15s ease;
      padding: 0;
    }
    .cp-bar-action:hover { color: rgba(255,255,255,0.7); background: rgba(255,255,255,0.06); }
    .cp-bar-action:active { transform: scale(0.9); transition-duration: 0.06s; }
    .cp-session-menu {
      display: none; position: absolute;
      top: calc(100% + 2px); left: 8px; right: 8px;
      background: rgba(12, 12, 14, 0.98);
      backdrop-filter: blur(20px);
      -webkit-backdrop-filter: blur(20px);
      border: 1px solid rgba(255,255,255,0.08);
      border-radius: 10px; padding: 4px;
      z-index: 310; max-height: 360px; overflow-y: auto;
      box-shadow: var(--shadow-lg);
      scrollbar-width: thin;
      scrollbar-color: rgba(255,255,255,0.06) transparent;
    }
    .cp-session-menu.open { display: block; }
    .cp-session-menu::-webkit-scrollbar { width: 3px; }
    .cp-session-menu::-webkit-scrollbar-thumb { background: rgba(255,255,255,0.08); border-radius: 3px; }
    .cp-sess-group {
      font-size: 9px; font-family: 'JetBrains Mono', monospace;
      color: rgba(255,255,255,0.2); letter-spacing: 0.5px;
      text-transform: uppercase; padding: 6px 8px 2px;
    }
    .cp-sess-group:first-child { padding-top: 4px; }
    .cp-sess-item {
      padding: 5px 8px; cursor: pointer; border-radius: 6px;
      transition: background 0.12s; position: relative;
    }
    .cp-sess-item:hover { background: rgba(255,255,255,0.06); }
    .cp-sess-item.active { background: rgba(255,255,255,0.08); }
    .cp-sess-prompt {
      font-size: 11px; color: rgba(255,255,255,0.5);
      white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
      line-height: 1.4;
    }
    .cp-sess-item:hover .cp-sess-prompt { color: rgba(255,255,255,0.8); }
    .cp-sess-item.active .cp-sess-prompt { color: rgba(255,255,255,0.75); }
    .cp-sess-meta {
      display: flex; align-items: center; gap: 5px;
      font-size: 9px; font-family: 'JetBrains Mono', monospace;
      color: rgba(255,255,255,0.2); margin-top: 1px;
    }
    .cp-sess-branch {
      background: rgba(255,255,255,0.06);
      padding: 0 4px; border-radius: 3px;
    }
    .cp-rename-input {
      background: rgba(255,255,255,0.08); border: 1px solid rgba(100,160,255,0.3);
      border-radius: 4px; color: rgba(255,255,255,0.9);
      font-size: 11px; font-family: 'JetBrains Mono', monospace;
      padding: 2px 6px; width: 100%; outline: none;
    }
    .cp-rename-input:focus { border-color: rgba(100,160,255,0.5); }
    .cp-dna-btn {
      background: rgba(255,255,255,0.04); border: 1px solid rgba(255,255,255,0.08);
      border-radius: 4px; color: rgba(255,255,255,0.4);
      font-size: 10px; font-family: 'JetBrains Mono', monospace;
      padding: 2px 6px; margin-left: 6px; cursor: pointer;
      transition: color 0.15s, background 0.15s;
      white-space: nowrap;
    }
    .cp-dna-btn:hover { color: rgba(255,180,80,0.9); background: rgba(255,180,80,0.08); border-color: rgba(255,180,80,0.3); }
    /* ── Name session modal ── */
    .cp-name-modal-overlay {
      position: absolute; inset: 0;
      background: rgba(0,0,0,0.55);
      backdrop-filter: blur(6px); -webkit-backdrop-filter: blur(6px);
      display: flex; align-items: center; justify-content: center;
      z-index: 300; border-radius: 16px;
      animation: cp-name-fade 0.16s ease-out;
    }
    @keyframes cp-name-fade { from { opacity: 0; } to { opacity: 1; } }
    .cp-name-modal {
      background: rgba(24,26,30,0.98);
      border: 0.5px solid rgba(255,255,255,0.12);
      border-radius: 12px; padding: 18px 18px 14px;
      width: calc(100% - 48px); max-width: 380px;
      box-shadow: 0 20px 40px rgba(0,0,0,0.4);
      display: flex; flex-direction: column; gap: 12px;
    }
    .cp-name-modal-row {
      display: flex; flex-direction: column; gap: 4px;
    }
    .cp-name-modal-label {
      font-size: 10px; opacity: 0.55;
      color: rgba(255,255,255,0.7);
      text-transform: uppercase; letter-spacing: 0.04em;
      font-family: 'JetBrains Mono', monospace;
    }
    .cp-name-modal-select {
      background: rgba(255,255,255,0.06);
      border: 1px solid rgba(255,255,255,0.12);
      border-radius: 6px; padding: 8px 10px;
      color: rgba(255,255,255,0.92);
      font: inherit; font-size: 12px;
      font-family: 'JetBrains Mono', monospace;
      outline: none;
      appearance: none; -webkit-appearance: none;
    }
    .cp-name-modal-select:focus {
      border-color: rgba(100,160,255,0.5);
      background: rgba(255,255,255,0.08);
    }
    .cp-name-modal-select:disabled {
      opacity: 0.5; cursor: not-allowed;
    }
    .cp-name-modal-title {
      color: rgba(255,255,255,0.9); font-size: 13px; font-weight: 500;
    }
    .cp-name-modal-input {
      background: rgba(255,255,255,0.06);
      border: 1px solid rgba(255,255,255,0.12);
      border-radius: 6px; padding: 8px 10px;
      color: rgba(255,255,255,0.92);
      font: inherit; font-size: 12px;
      font-family: 'JetBrains Mono', monospace;
      outline: none;
    }
    .cp-name-modal-input:focus {
      border-color: rgba(100,160,255,0.5);
      background: rgba(255,255,255,0.08);
    }
    .cp-name-modal-actions {
      display: flex; justify-content: flex-end; gap: 8px;
    }
    .cp-name-modal-btn {
      padding: 6px 14px; border-radius: 6px;
      font: inherit; font-size: 12px;
      font-family: 'JetBrains Mono', monospace;
      cursor: pointer;
      transition: background 0.15s, color 0.15s, border-color 0.15s;
      border: 1px solid transparent;
    }
    .cp-name-modal-btn.skip {
      background: transparent;
      color: rgba(255,255,255,0.5);
      border-color: rgba(255,255,255,0.1);
    }
    .cp-name-modal-btn.skip:hover {
      color: rgba(255,255,255,0.85);
      background: rgba(255,255,255,0.04);
    }
    .cp-name-modal-btn.save {
      background: rgba(100,160,255,0.18);
      border-color: rgba(100,160,255,0.35);
      color: rgba(160,200,255,0.95);
    }
    .cp-name-modal-btn.save:hover {
      background: rgba(100,160,255,0.28);
    }
    .cp-sess-rename {
      display: none; position: absolute; right: 6px; top: 50%; transform: translateY(-50%);
      background: none; border: none; cursor: pointer; padding: 2px 4px;
      color: rgba(255,255,255,0.15); font-size: 10px;
      transition: color 0.15s;
    }
    .cp-sess-item:hover .cp-sess-rename { display: block; }
    .cp-sess-rename:hover { color: rgba(100,160,255,0.7); }
    .cp-sess-new {
      padding: 5px 8px; cursor: pointer; border-radius: 6px;
      font-size: 11px; color: rgba(255,255,255,0.35);
      font-family: 'JetBrains Mono', monospace;
      transition: background 0.12s, color 0.12s;
      border-bottom: 1px solid rgba(255,255,255,0.04);
      margin-bottom: 2px;
    }
    .cp-sess-new:hover { background: rgba(255,255,255,0.05); color: rgba(255,255,255,0.6); }
    .cp-sess-loading {
      padding: 12px 8px; text-align: center;
      font-size: 10px; color: rgba(255,255,255,0.2);
      font-family: 'JetBrains Mono', monospace;
    }

    /* ── Session menu search & filters ── */
    .cp-sess-search {
      position: sticky; top: 0; z-index: 2;
      background: rgba(12, 12, 14, 0.98);
      padding: 6px 6px 0; display: flex; flex-direction: column; gap: 4px;
    }
    .cp-sess-search-row {
      display: flex; align-items: center; gap: 4px;
    }
    .cp-sess-search-input {
      flex: 1; background: rgba(255,255,255,0.05); border: 1px solid rgba(255,255,255,0.08);
      border-radius: 6px; color: rgba(255,255,255,0.8); font-size: 10px;
      font-family: 'JetBrains Mono', monospace; padding: 5px 8px 5px 26px;
      outline: none; transition: border-color 0.15s;
    }
    .cp-sess-search-input::placeholder { color: rgba(255,255,255,0.2); }
    .cp-sess-search-input:focus { border-color: rgba(100,160,255,0.35); }
    .cp-sess-search-icon {
      position: absolute; left: 14px; top: 50%; transform: translateY(-50%);
      width: 12px; height: 12px; color: rgba(255,255,255,0.2); pointer-events: none;
    }
    .cp-sess-search-wrap { position: relative; flex: 1; display: flex; align-items: center; }
    .cp-sess-refresh-btn {
      background: none; border: none; cursor: pointer; padding: 4px;
      color: rgba(255,255,255,0.2); transition: color 0.15s, transform 0.3s;
      display: flex; align-items: center; justify-content: center;
    }
    .cp-sess-refresh-btn:hover { color: rgba(255,255,255,0.5); }
    .cp-sess-refresh-btn.spinning { animation: cp-sess-spin 0.6s linear; }
    @keyframes cp-sess-spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }
    .cp-sess-filters {
      display: flex; align-items: center; gap: 4px; padding: 0 2px 4px;
      flex-wrap: wrap;
    }
    .cp-sess-filter-pill {
      background: rgba(255,255,255,0.04); border: 1px solid rgba(255,255,255,0.06);
      border-radius: 4px; color: rgba(255,255,255,0.3); font-size: 9px;
      font-family: 'JetBrains Mono', monospace; padding: 2px 6px;
      cursor: pointer; transition: all 0.12s; user-select: none;
      white-space: nowrap;
    }
    .cp-sess-filter-pill:hover { color: rgba(255,255,255,0.5); border-color: rgba(255,255,255,0.1); }
    .cp-sess-filter-pill.active {
      background: rgba(100,160,255,0.12); border-color: rgba(100,160,255,0.25);
      color: rgba(100,160,255,0.8);
    }
    .cp-sess-branch-select {
      background: rgba(255,255,255,0.04); border: 1px solid rgba(255,255,255,0.06);
      border-radius: 4px; color: rgba(255,255,255,0.3); font-size: 9px;
      font-family: 'JetBrains Mono', monospace; padding: 2px 4px;
      cursor: pointer; outline: none; max-width: 120px;
    }
    .cp-sess-branch-select:focus { border-color: rgba(100,160,255,0.3); }
    .cp-sess-branch-select option { background: #1a1a1e; color: rgba(255,255,255,0.7); }

    /* ── Archive button on session items ── */
    .cp-sess-archive-btn {
      display: none; position: absolute; right: 24px; top: 50%; transform: translateY(-50%);
      background: none; border: none; cursor: pointer; padding: 2px 4px;
      color: rgba(255,255,255,0.15); font-size: 10px; transition: color 0.15s;
    }
    .cp-sess-item:hover .cp-sess-archive-btn { display: block; }
    .cp-sess-archive-btn:hover { color: rgba(255,180,50,0.7); }
    .cp-sess-item--archived {
      opacity: 0.35;
    }
    .cp-sess-item--archived .cp-sess-prompt { font-style: italic; }
    .cp-sess-unarchive-btn {
      display: none; position: absolute; right: 24px; top: 50%; transform: translateY(-50%);
      background: none; border: none; cursor: pointer; padding: 2px 4px;
      color: rgba(100,200,120,0.4); font-size: 10px; transition: color 0.15s;
    }
    .cp-sess-item--archived:hover .cp-sess-unarchive-btn { display: block; }
    .cp-sess-unarchive-btn:hover { color: rgba(100,200,120,0.8); }

    /* ── Infinite scroll sentinel ── */
    .cp-sess-sentinel {
      display: flex; align-items: center; justify-content: center;
      padding: 8px; min-height: 24px;
    }
    .cp-sess-sentinel-spinner {
      width: 14px; height: 14px; border: 2px solid rgba(255,255,255,0.06);
      border-top-color: rgba(100,160,255,0.4); border-radius: 50%;
      animation: cp-sess-spin 0.6s linear infinite;
    }
    .cp-sess-no-more {
      font-size: 9px; color: rgba(255,255,255,0.12);
      font-family: 'JetBrains Mono', monospace;
      text-align: center; padding: 6px;
    }

    /* ── Claude session pills in shared tray ── */
    .cp-session-pill {
      position: relative;
      overflow: hidden;
      border-color: rgba(212, 162, 127, 0.14);
      transition: border-color 0.2s;
    }
    /* A working pill's ring: a conic gradient turning inside the 1px border (the mask keeps only the
       ring). The gradient is a square box that turns (rotate, run by the compositor) under the mask; an
       animated custom property (the old --cp-pill-angle) repainted the pill on the main thread every
       frame for as long as a session worked. The square is wider than the pill's diagonal, so the ring
       is the same conic gradient at every angle. */
    .cp-pill-ring {
      position: absolute; inset: 0;
      display: none;
      border-radius: 8px;
      padding: 1px;
      overflow: hidden;
      pointer-events: none;
      -webkit-mask: linear-gradient(#fff 0 0) content-box, linear-gradient(#fff 0 0);
      -webkit-mask-composite: xor;
      mask: linear-gradient(#fff 0 0) content-box, linear-gradient(#fff 0 0);
      mask-composite: exclude;
    }
    .cp-pill-ring > i {
      position: absolute; left: 50%; top: 50%;
      width: calc(100% + 32px);
      aspect-ratio: 1;
      translate: -50% -50%;
      background: conic-gradient(
        rgba(212,162,127,0.0) 0%,
        rgba(212,162,127,0.6) 25%,
        rgba(212,162,127,0.12) 50%,
        rgba(212,162,127,0.6) 75%,
        rgba(212,162,127,0.0) 100%
      );
      animation: cp-pill-ring-turn 2.4s linear infinite;
    }
    .cp-session-pill.cp-pill-running {
      border-color: transparent;
    }
    .cp-session-pill.cp-pill-running .cp-pill-ring { display: block; }
    @keyframes cp-pill-ring-turn {
      to { rotate: 360deg; }
    }
    .cp-session-pill:hover { border-color: rgba(212, 162, 127, 0.28); }
    .cp-session-pill:hover .cp-pill-ring > i {
      background: conic-gradient(
        rgba(212,162,127,0.0) 0%,
        rgba(212,162,127,0.8) 25%,
        rgba(212,162,127,0.20) 50%,
        rgba(212,162,127,0.8) 75%,
        rgba(212,162,127,0.0) 100%
      );
    }
    /* The ring turns on Windows as everywhere (it was a still border there until 2026-11-15): the turn is
       the compositor's, nothing is restyled or repainted per frame (tests/windows-visuals.test.mjs). */
    body.ui-interacting .cp-pill-ring > i { animation-play-state: paused; }
    .cp-session-pill .term-minimized-pill-icon { color: rgba(212, 162, 127, 0.45); transition: color 0.2s; }
    .cp-session-pill.cp-pill-running .term-minimized-pill-icon { color: rgba(212, 162, 127, 1); }
    .cp-session-pill:hover .term-minimized-pill-icon { color: rgba(212, 162, 127, 0.85); }
    .cp-session-pill .term-minimized-pill-icon svg { width: 12px; height: 12px; }
    /* A session that waits on you (a permission, a plan, an MCP server's request, a question): the
       warn hairline and mark of the Assistant's and a detached window's pills, in place of the
       working look (paintPillState). */
    .cp-session-pill.cp-pill-attention { border-color: color-mix(in srgb, var(--accent-orange, #FFB74D) 42%, transparent); }
    .cp-session-pill.cp-pill-attention .term-minimized-pill-icon { color: var(--accent-orange, #FFB74D); }
    .cp-session-pill.cp-pill-enter {
      animation: cp-pill-pop-in 0.25s cubic-bezier(0.34, 1.56, 0.64, 1) forwards;
    }
    @keyframes cp-pill-pop-in {
      0% { opacity: 0; transform: scale(0.6) translateX(12px); }
      100% { opacity: 1; transform: scale(1) translateX(0); }
    }
    .cp-session-pill.cp-pill-running .term-minimized-pill-label::before {
      content: ''; display: inline-block; width: 8px; height: 8px;
      border-radius: 50%; background: rgba(212, 162, 127, 1);
      box-shadow: 0 0 8px rgba(212, 162, 127, 0.75), 0 0 14px rgba(212, 162, 127, 0.35);
      margin-right: 6px; vertical-align: middle;
      animation: cp-pill-pulse 1.2s ease-in-out infinite;
      flex-shrink: 0;
    }
    .cp-session-pill.cp-pill-running::after {
      content: '';
      position: absolute;
      left: 0; top: 0; bottom: 0;
      width: 2px;
      background: linear-gradient(180deg, rgba(212,162,127,0), rgba(212,162,127,0.95), rgba(212,162,127,0));
      animation: cp-pill-pulse 1.2s ease-in-out infinite;
      pointer-events: none;
    }
    @keyframes cp-pill-pulse { 0%,100% { opacity: 0.4; } 50% { opacity: 1; } }
    /* Reduced motion: the ring, the dot and the edge hold still (the working look stays). */
    @media (prefers-reduced-motion: reduce) {
      .cp-pill-ring > i,
      .cp-session-pill.cp-pill-running .term-minimized-pill-label::before,
      .cp-session-pill.cp-pill-running::after { animation: none; }
    }

    /* ── Think intensity toggle ── */
    /* ── Shared toggle base ── */
    .cp-toggle-icon { width: 10px; height: 10px; display: block; flex-shrink: 0; }

    /* ── Toggle buttons — flat text + underline indicator ── */
    .cp-think-toggle, .cp-plan-toggle, .cp-auto-toggle {
      background: transparent; border: none;
      color: rgba(255,255,255,0.22); cursor: pointer;
      font-size: 9px; font-family: 'JetBrains Mono', monospace; font-weight: 600;
      text-transform: uppercase; letter-spacing: 0.6px;
      padding: 4px 7px 6px;
      transition: color 0.2s, transform 0.2s;
      flex-shrink: 0;
      display: inline-flex; align-items: center; gap: 3px;
      position: relative;
    }
    /* underline indicator — hidden by default */
    .cp-think-toggle::after, .cp-plan-toggle::after, .cp-auto-toggle::after {
      content: '';
      position: absolute; bottom: 0; left: 25%; right: 25%;
      height: 1.5px; border-radius: 1px;
      background: rgba(255,255,255,0.35);
      transform: scaleX(0);
      transition: transform 0.25s cubic-bezier(0.22, 0.68, 0, 1.2), background 0.2s;
    }
    .cp-think-toggle:hover, .cp-plan-toggle:hover, .cp-auto-toggle:hover {
      color: rgba(255,255,255,0.5);
      transform: translateY(-1px);
    }
    .cp-think-toggle:hover::after, .cp-plan-toggle:hover::after, .cp-auto-toggle:hover::after {
      transform: scaleX(1);
      background: rgba(255,255,255,0.2);
    }
    .cp-think-toggle:active, .cp-plan-toggle:active, .cp-auto-toggle:active {
      transform: translateY(0px) scale(0.96);
      transition-duration: 0.08s;
    }

    /* ── Think toggle specifics ── */
    .cp-think-icon { display: flex; align-items: center; transition: opacity 0.25s; opacity: 0.35; }
    .cp-think-icon svg { display: block; }
    .cp-think-label { transition: color 0.25s; }
    .cp-think-dots {
      display: flex; gap: 2px; align-items: center; margin-left: 2px;
    }
    .cp-think-dots i {
      display: block; width: 3px; height: 3px; border-radius: 50%;
      background: currentColor; opacity: 0.1; font-style: normal;
      transition: opacity 0.3s, background 0.3s, transform 0.3s;
    }
    .cp-think-dots i.lit { opacity: 1; transform: scale(1.2); }
    .cp-think-toggle[data-effort="off"] .cp-think-dots { display: none; }

    /* Think effort levels — progressive brightness + underline */
    .cp-think-toggle[data-effort="low"] {
      color: rgba(255,255,255,0.35);
    }
    .cp-think-toggle[data-effort="low"]::after { transform: scaleX(0.4); background: rgba(255,255,255,0.2); }
    .cp-think-toggle[data-effort="low"] .cp-think-icon { opacity: 0.45; }
    .cp-think-toggle[data-effort="low"] .cp-think-dots i.lit { background: rgba(255,255,255,0.35); }

    .cp-think-toggle[data-effort="medium"] {
      color: rgba(255,255,255,0.45);
    }
    .cp-think-toggle[data-effort="medium"]::after { transform: scaleX(0.6); background: rgba(255,255,255,0.3); }
    .cp-think-toggle[data-effort="medium"] .cp-think-icon { opacity: 0.55; }
    .cp-think-toggle[data-effort="medium"] .cp-think-dots i.lit { background: rgba(255,255,255,0.4); }

    .cp-think-toggle[data-effort="high"] {
      color: rgba(255,255,255,0.55);
    }
    .cp-think-toggle[data-effort="high"]::after { transform: scaleX(0.8); background: rgba(255,255,255,0.4); }
    .cp-think-toggle[data-effort="high"] .cp-think-icon { opacity: 0.65; }
    .cp-think-toggle[data-effort="high"] .cp-think-dots i.lit { background: rgba(255,255,255,0.5); }

    .cp-think-toggle[data-effort="xhigh"] {
      color: rgba(255,255,255,0.62);
    }
    .cp-think-toggle[data-effort="xhigh"]::after { transform: scaleX(0.9); background: rgba(255,255,255,0.45); }
    .cp-think-toggle[data-effort="xhigh"] .cp-think-icon { opacity: 0.72; }
    .cp-think-toggle[data-effort="xhigh"] .cp-think-dots i.lit { background: rgba(255,255,255,0.55); }

    .cp-think-toggle[data-effort="max"] {
      color: rgba(255,255,255,0.7);
    }
    .cp-think-toggle[data-effort="max"]::after { transform: scaleX(1); background: rgba(255,255,255,0.5); }
    .cp-think-toggle[data-effort="max"] .cp-think-icon { opacity: 0.8; }
    .cp-think-toggle[data-effort="max"] .cp-think-dots i.lit { background: rgba(255,255,255,0.6); }

    /* Model advertises no effort levels (e.g. Haiku) — thinking is not selectable. */
    .cp-think-toggle.disabled {
      opacity: 0.35;
      pointer-events: none;
    }

    /* ── Plan toggle active — underline + color ── */
    .cp-plan-toggle.active {
      color: rgba(130, 175, 255, 0.85);
    }
    .cp-plan-toggle.active::after {
      transform: scaleX(1);
      background: rgba(130, 175, 255, 0.6);
    }
    .cp-plan-toggle.active:hover {
      color: rgba(150, 190, 255, 1);
      transform: translateY(-1px);
    }

    /* ── Auto toggle active — underline + color ── */
    .cp-auto-toggle.active {
      color: rgba(100, 210, 140, 0.85);
    }
    .cp-auto-toggle.active::after {
      transform: scaleX(1);
      background: rgba(100, 210, 140, 0.6);
    }
    .cp-auto-toggle.active:hover {
      color: rgba(120, 230, 160, 1);
      transform: translateY(-1px);
    }

    /* ── Thinking timer ── */
    .cp-messages .think-timer {
      font-size: 9px; font-family: 'JetBrains Mono', monospace;
      color: rgba(255,255,255,0.12); margin-left: 4px;
    }

    /* ── Path attachment chips (for Send to AI) ── */
    .cp-path-chip {
      display: flex; align-items: center; gap: 5px;
      background: rgba(100,160,255,0.06);
      border: 1px solid rgba(100,160,255,0.12);
      border-radius: 6px; padding: 4px 6px 4px 8px;
      flex-shrink: 0;
    }
    .cp-path-chip-icon {
      color: rgba(100,160,255,0.4); flex-shrink: 0;
    }
    .cp-path-chip-icon svg { width: 12px; height: 12px; }
    .cp-path-chip-name {
      font-size: 10px; font-family: 'JetBrains Mono', monospace;
      color: rgba(100,160,255,0.6); white-space: nowrap;
      overflow: hidden; text-overflow: ellipsis; max-width: 140px;
    }
    .cp-path-chip-x {
      background: none; border: none; color: rgba(255,255,255,0.2);
      cursor: pointer; font-size: 12px; line-height: 1; padding: 0 1px;
      transition: color 0.15s;
    }
    .cp-path-chip-x:hover { color: rgba(255,60,60,0.8); }

    /* ── Queue tray ── */
    .cp-queue-tray {
      margin: 0 8px 4px;
      border-radius: 10px;
      background: rgba(255,255,255,0.03);
      border: 0.5px solid rgba(255,255,255,0.06);
      overflow: hidden;
    }
    .cp-queue-tray[hidden] { display: none; }
    .cp-queue-header {
      display: flex; align-items: center; gap: 6px;
      padding: 5px 8px;
      cursor: pointer;
      user-select: none;
    }
    .cp-queue-title {
      font-size: 10px; font-weight: 600;
      text-transform: uppercase; letter-spacing: 0.5px;
      color: rgba(255,255,255,0.5);
      flex: 1;
    }
    .cp-queue-count {
      font-size: 10px; font-weight: 700;
      color: rgba(120,180,255,0.9);
      background: rgba(120,180,255,0.12);
      padding: 1px 6px; border-radius: 8px;
      min-width: 16px; text-align: center;
      transition: color 0.2s, background 0.2s;
    }
    .cp-queue-count.pulse {
      animation: cp-queue-pulse 0.4s ease;
    }
    @keyframes cp-queue-pulse {
      0% { transform: scale(1); }
      50% { transform: scale(1.3); }
      100% { transform: scale(1); }
    }
    .cp-queue-tray.paused .cp-queue-count {
      color: rgba(255,180,60,0.9);
      background: rgba(255,180,60,0.12);
    }
    .cp-queue-actions { display: flex; gap: 2px; }
    .cp-queue-actions button {
      background: none; border: none; color: rgba(255,255,255,0.4);
      cursor: pointer; padding: 2px 4px; border-radius: 4px;
      transition: color 0.15s, background 0.15s;
    }
    .cp-queue-actions button:hover {
      color: rgba(255,255,255,0.8);
      background: rgba(255,255,255,0.06);
    }
    .cp-queue-expand {
      background: none; border: none; color: rgba(255,255,255,0.3);
      cursor: pointer; padding: 2px; transition: transform 0.2s;
    }
    .cp-queue-tray.expanded .cp-queue-expand { transform: rotate(180deg); }
    .cp-queue-pause.paused { color: rgba(255,180,60,0.9) !important; }

    /* Queue items container */
    .cp-queue-items {
      max-height: 0; overflow: hidden;
      transition: max-height 0.25s cubic-bezier(0.16, 1, 0.3, 1);
      padding: 0 6px;
    }
    .cp-queue-tray.expanded .cp-queue-items {
      max-height: 200px; overflow-y: auto;
      padding-bottom: 6px;
    }

    /* Individual queue item */
    .cp-queue-item {
      display: flex; align-items: center; gap: 4px;
      padding: 4px 6px;
      margin-top: 3px;
      background: rgba(255,255,255,0.03);
      border: 0.5px solid rgba(255,255,255,0.05);
      border-radius: 6px;
      font-size: 11px; color: rgba(255,255,255,0.7);
      cursor: move;
      transition: background 0.15s, border-color 0.15s;
    }
    .cp-queue-item:hover {
      background: rgba(255,255,255,0.06);
      border-color: rgba(255,255,255,0.1);
    }
    .cp-queue-item.dragging { opacity: 0.4; background: rgba(120,180,255,0.08); }
    .cp-queue-item.drag-over { border-color: rgba(120,180,255,0.4); border-style: dashed; }
    .cp-queue-item.sending {
      border-color: rgba(120,180,255,0.5);
      background: rgba(120,180,255,0.08);
    }
    .cp-queue-drag {
      color: rgba(255,255,255,0.2); cursor: move;
      font-size: 10px; user-select: none; flex-shrink: 0;
    }
    .cp-queue-text {
      flex: 1; overflow: hidden; text-overflow: ellipsis;
      white-space: nowrap; min-width: 0;
    }
    .cp-queue-text input {
      width: 100%; background: rgba(0,0,0,0.3);
      border: 1px solid rgba(120,180,255,0.3);
      border-radius: 4px; color: #fff; font-size: 11px;
      padding: 2px 4px; outline: none;
    }
    .cp-queue-edit, .cp-queue-remove {
      background: none; border: none;
      color: rgba(255,255,255,0.3); cursor: pointer;
      padding: 1px 3px; border-radius: 3px; flex-shrink: 0;
      font-size: 10px; transition: color 0.15s;
    }
    .cp-queue-edit:hover, .cp-queue-remove:hover { color: rgba(255,255,255,0.8); }
    .cp-queue-remove:hover { color: rgba(255,100,100,0.9) !important; }
    .cp-queue-attach-badge {
      font-size: 9px; color: rgba(120,180,255,0.7); flex-shrink: 0;
    }

    /* Queue send icon */
    .cp-send.queue-mode { }
    .cp-send.queue-mode svg { opacity: 0.9; }

    /* ── Reading pass (2026-11-21): what the agent did is legible and quiet, what it answered leads ──
       An answer's prose, tables and code are ./ui-output.js. This block is the rest of the transcript: tool rows,
       thinking, notices and the turn's footer were 8.5–10.5px at 20–30% white. They keep their mono voice, their
       place and every control; the sizes are 11px (9.5px for the small-caps label) and the faint text is the
       secondary token. Nothing moved and nothing was removed. */
    .cp-messages .msg-bubble { font-size: 13px; }
    .cp-messages .tool-name { font-size: 11px; }
    .cp-messages .tool-detail { font-size: 11px; color: var(--t-secondary); }
    .cp-messages .tool-section-label { font-size: 9.5px; color: var(--t-secondary); letter-spacing: 0.08em; }
    .cp-messages .tool-section { font-size: 11px; color: var(--t-primary); word-break: normal; overflow-wrap: anywhere; }
    .cp-messages .cp-bash-cmd, .cp-messages .cp-bash-out, .cp-messages .cp-result-text { font-size: 11px; word-break: normal; overflow-wrap: anywhere; }
    .msg-thinking-content { font-size: 11px; color: var(--t-secondary); line-height: 1.6; }
    .cp-messages .msg-status { font-size: 11px; color: var(--t-secondary); }
    .cp-messages .msg-error, .cp-messages .msg-warn { font-size: 11px; }
    .cp-messages .msg-tools-summary { font-size: 10.5px; color: var(--t-secondary); }
    .cp-messages .cp-turn-footer { font-size: 10.5px; color: var(--t-secondary); }
    .cp-messages .cp-msg-note { font-size: 11px; color: var(--t-secondary); }
    .cp-messages .cp-tool-group-text { color: var(--t-primary); }
    /* What the agent says while it works (a reply with tool calls under it) is secondary text; its answer is
       primary. Colour only: nothing moves when a tool call joins a reply. */
    .cp-messages .msg-content:has(> .tool-card, > .cp-tool-group) > .msg-body { --sbo-text: var(--t-primary); --sbo-strong: var(--t-bright); }
    /* The answer after the work: a hairline at the top of its row, drawn when the turn's footer lands. It is a
       background, so it takes no room and nothing moves when it appears. */
    .cp-messages .msg-assistant:has(.tool-card, .cp-tool-group) + .msg-assistant:has(+ .cp-turn-footer) {
      background: linear-gradient(var(--b-light), var(--b-light)) no-repeat 48px 0 / calc(100% - 62px) 1px;
    }
  `;
  document.head.appendChild(style);
  // The Copy button of every code block: its stylesheet and its one click listener, in this document.
  installCodeCopy(document);
  // The reading layer of an agent's answer (prose, tables, code): one stylesheet for the six panels.
  installOutput(document);
}

// ── Custom dropdown helpers ──
function ddSetup(dd) {
  dd._value = '';
  dd.addEventListener('click', (e) => {
    if (e.target.closest('.cp-dd-item')) return;
    // close all others
    _panel.querySelectorAll('.cp-dropdown.open').forEach(d => { if (d !== dd) d.classList.remove('open'); });
    dd.classList.toggle('open');
  });
}
function ddPopulate(dd, items, selectedValue) {
  dd._value = '';
  dd.querySelector('.cp-dd-label').textContent = dd.dataset.placeholder || 'select...';
  dd.classList.remove('has-value');
  const menu = dd.querySelector('.cp-dd-menu');
  menu.innerHTML = '';
  for (const item of items) {
    const el = document.createElement('div');
    el.className = 'cp-dd-item' + (item.value === selectedValue ? ' selected' : '');
    el.textContent = item.label;
    el.dataset.value = item.value;
    el.addEventListener('click', () => {
      dd._value = item.value;
      dd.querySelector('.cp-dd-label').textContent = item.label;
      dd.classList.add('has-value');
      dd.classList.remove('open');
      menu.querySelectorAll('.cp-dd-item').forEach(i => i.classList.remove('selected'));
      el.classList.add('selected');
      dd.dispatchEvent(new Event('change'));
    });
    menu.appendChild(el);
  }
  if (selectedValue) {
    const match = items.find(i => i.value === selectedValue);
    if (match) { dd.querySelector('.cp-dd-label').textContent = match.label; dd.classList.add('has-value'); dd._value = selectedValue; }
  }
}
function ddGetValue(dd) { return dd?._value || ''; }

// ── Model dropdown with default-model support ──
function ddPopulateModels(dd, items, selectedValue) {
  const menu = dd.querySelector('.cp-dd-menu');
  menu.innerHTML = '';
  const defModel = _getDefaultModel();
  for (const item of items) {
    const el = document.createElement('div');
    el.className = 'cp-dd-item cp-dd-model-item' + (item.value === selectedValue ? ' selected' : '');
    const label = document.createElement('span');
    label.className = 'cp-dd-model-label';
    label.textContent = item.label;
    el.appendChild(label);
    const star = document.createElement('span');
    star.className = 'cp-dd-model-star' + (item.value === defModel ? ' is-default' : '');
    star.innerHTML = '&#9733;';
    star.title = item.value === defModel ? 'Default model' : 'Set as default';
    star.addEventListener('click', (e) => {
      e.stopPropagation();
      storage.setItem(STOR.defaultModel, item.value);
      // Update all stars in this menu
      menu.querySelectorAll('.cp-dd-model-star').forEach(s => {
        s.classList.remove('is-default');
        s.title = 'Set as default';
      });
      star.classList.add('is-default');
      star.title = 'Default model';
    });
    el.appendChild(star);
    el.dataset.value = item.value;
    el.addEventListener('click', () => {
      dd._value = item.value;
      dd.querySelector('.cp-dd-label').textContent = item.label;
      dd.classList.add('has-value');
      dd.classList.remove('open');
      menu.querySelectorAll('.cp-dd-item').forEach(i => i.classList.remove('selected'));
      el.classList.add('selected');
      dd.dispatchEvent(new Event('change'));
    });
    menu.appendChild(el);
  }
  if (selectedValue) {
    const match = items.find(i => i.value === selectedValue);
    if (match) { dd.querySelector('.cp-dd-label').textContent = match.label; dd.classList.add('has-value'); dd._value = selectedValue; }
  }
}

// ── Model helpers ──
// Model ids come from the CLI (/api/claude/config) and are already spawn-ready —
// they carry the `[1m]` suffix that selects the 1M-token context window. Values
// stored before live discovery used a "<id>:<contextWindow>" composite, so both
// forms are decoded here; every spawn site (WebSocket query, agent, loop, exec
// profile) gets a CLI-ready id either way.
function _getSelectedModel() {
  const raw = ddGetValue(_panel?.querySelector('#cp-model'));
  return _models.find(m => m.id === raw) || null;
}
// Map a stored selection onto the live list. Values saved before live discovery are
// composites ("claude-opus-4-8:1000000") for models the CLI may no longer offer, so an
// unmatched value falls back to the CLI's own default rather than blanking the
// dropdown and silently spawning with no --model.
function _resolveModelValue(items, stored) {
  if (stored && items.some(i => i.value === stored)) return stored;
  const fallback = _models.find(m => m.tier === 'default') || _models[0];
  return fallback?.id || '';
}
function _getModelId() {
  const raw = ddGetValue(_panel?.querySelector('#cp-model'));
  if (!raw.includes(':')) return raw;
  const [id, cwRaw] = raw.split(':');
  if (!id) return '';
  const cw = cwRaw ? parseInt(cwRaw, 10) : 0;
  return cw > 200000 ? `${id}[1m]` : id;
}
// Denominator of the context gauge, /context and /doctor (see cp-context-window.js).
// Reads the tab's own model, not the shared dropdown: ddPopulateModels leaves the
// previous tab's value in place while the catalog is still empty.
function _contextWindowFor(tab) {
  const u = tab?.usage || {};
  // Always a number (0 = unknown): the gauge and /context put it into markup,
  // and a stored snapshot can hand back anything.
  return Number(gaugeContextWindow({
    reported: tab?.contextWindow || 0,
    selected: catalogContextWindow(_models, tab?.model || _getDefaultModel()),
    used: (u.inputTokens || 0) + (u.cacheRead || 0) + (u.cacheWrite || 0),
    models: _models,
  })) || 0;
}

// ── Default model helper ──
function _getDefaultModel() {
  return storage.getItem(STOR.defaultModel) || '';
}

// ── Think intensity helpers ──
function _setEffort(btn, level) {
  if (!btn) return;
  btn.dataset.effort = level;
  const label = btn.querySelector('.cp-think-label');
  if (label) label.textContent = thinkToggleText('label', level, t);
  // On a model that always thinks the first stop is the model's default, never "Thinking off".
  const view = thinkToggleView(level, _getSelectedModel());
  btn.setAttribute('data-tooltip', view.corrected ? view.title : thinkToggleText('title', level, t));
  // Light up dots based on level
  const dots = btn.querySelectorAll('.cp-think-dots i');
  const count = { off: 0, low: 1, medium: 2, high: 3, xhigh: 4, max: 5 }[level] || 0;
  dots.forEach((d, i) => { d.classList.toggle('lit', i < count); });
}
function _getEffort() {
  const btn = _panel?.querySelector('#cp-think-toggle');
  const val = btn?.dataset.effort || 'off';
  return val === 'off' ? null : val;
}
// Whether thinking blocks are drawn: a level is picked, or the model always thinks (Off cannot hide what runs).
function _showsThinking() {
  return !!_getEffort() || thinkingAlwaysOn(_getSelectedModel());
}
// The selected effort in words for /doctor and /status: Off reads as the model default where it cannot be off.
function _effortWord() {
  return _getEffort() || (thinkingAlwaysOn(_getSelectedModel()) ? 'model default' : 'off');
}

// Levels the currently selected model advertises, in CLI order, always led by 'off'.
// Falls back to the full ladder for models the CLI didn't describe (legacy saved ids).
function _effortLevelsForModel() {
  const model = _getSelectedModel();
  const advertised = model?.effortLevels;
  if (!Array.isArray(advertised)) return EFFORT_LEVELS;
  return ['off', ...advertised.filter(id => id !== 'off')];
}

// Whether the tab's model (the selector's, for the active tab) has effort levels.
function _modelSupportsEffort(tab) {
  if (tab === activeTab()) return _effortLevelsForModel().length > 1;
  const model = tab?.model ? _models.find(m => m.id === tab.model) : null;
  return !Array.isArray(model?.effortLevels) || model.effortLevels.some(id => id !== 'off');
}

// The tab's model row (the selector's, for the active tab), or null.
function _tabModelRow(tab) {
  if (tab === activeTab()) return _getSelectedModel();
  return tab?.model ? _models.find(m => m.id === tab.model) || null : null;
}

// Some models have no thinking at all (Haiku). Disable the toggle and force 'off'
// rather than passing a --effort the CLI will ignore.
function _syncThinkAvailability({ announce = false } = {}) {
  const $think = _panel?.querySelector('#cp-think-toggle');
  if (!$think) return;
  const supported = _effortLevelsForModel().length > 1;
  $think.classList.toggle('disabled', !supported);
  $think.disabled = !supported;
  if (!supported && ($think.dataset.effort || 'off') !== 'off') {
    _setEffort($think, 'off');
    storage.setItem(STOR.effort, 'off');
    const tab = activeTab();
    if (tab) { tab.effort = 'off'; saveTabs(); }
  } else {
    // The tooltip follows the model: on one that always thinks, Off reads as the model default.
    _setEffort($think, $think.dataset.effort || 'off');
  }
  if (announce) _noteThinkingAlwaysOn(activeTab());
}

// Off picked (the Think toggle's first stop, or /session's Thinking) and a model picked that cannot turn its
// thinking off (cp-session-model.js thinkingAlwaysOn): said once per tab and model, so Off is never only implied.
function _noteThinkingAlwaysOn(tab) {
  const model = _getSelectedModel();
  if (!tab || !thinkingAlwaysOn(model) || tab._thinkOnNoted === model.id) return;
  const toggleOff = (tab.effort || 'off') === 'off' && _effortLevelsForModel().length > 1;
  if (!toggleOff && tab.session?.thinking !== 'off') return;
  tab._thinkOnNoted = model.id;
  appendStatus(tab, `Thinking off is not available on ${model.label || model.id}: ${THINKING_ALWAYS_ON_NOTE}. It runs at the model's default effort.`);
}

// Close dropdowns on outside click
document.addEventListener('click', (e) => {
  if (!e.target.closest('.cp-dropdown')) {
    document.querySelectorAll('.cp-dropdown.open').forEach(d => d.classList.remove('open'));
  }
});

// ── Tab lifecycle ──
// What a tab is before anything has happened in it. createTab() builds every
// tab from this, and a tab that leaves a temporary chat is put back to it
// (_afterTemporary), except for what CARRIED_OVER in cp/cp-temporary.js names:
// a field added here is covered there without being named.
function newTabState(sessionId = null, label = 'New chat', id = null) {
  // Capture current dropdown state for the new tab's project/model/effort
  const _$proj = _panel?.querySelector('#cp-project');
  const _$think = _panel?.querySelector('#cp-think-toggle');
  return {
    id: id || crypto.randomUUID(),
    sessionId,
    label,
    project: ddGetValue(_$proj) || '',       // per-tab project isolation
    model: _getDefaultModel(),                  // per-tab model — defaults to user's preferred model
    effort: _$think?.dataset.effort || 'off', // per-tab effort isolation
    ws: null,
    reconnectTimer: null,
    running: false,
    sessionCost: 0,
    messagesEl: null,
    thinkingEl: null,
    currentMsgEl: null,
    currentMsgId: null,
    attachedFiles: [],
    attachedImages: [],
    pendingAsk: null,
    pendingAskToolUseId: null,
    pendingAskRequestId: null,
    pillEl: null,
    draft: '',
    pendingLabel: null,        // authoritative label set before sessionId exists; applied when session starts
    titleState: sessionId || (label && label !== 'New chat') ? 'manual' : 'default',
    titleRequestId: null,
    titleRequestController: null,
    usage: { inputTokens: 0, outputTokens: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 0, // main loop's window as the CLI last reported it (result.modelUsage); 0 = not yet → selected model's
    mainModel: null,  // API model of the latest main-loop message — picks the main loop out of result.modelUsage
    compacting: false,
    turns: 0,
    thinkStartedAt: null,
    thinkTimerInterval: null,
    sendStartedAt: null,
    planMode: false,
    _permQueue: [],
    _activePerm: false,
    _msgBuffer: [],
    queue: [],
    queuePaused: false,
    queueExpanded: false,
    conversation: newConversation(), // names the conversation this tab holds; a queued prompt carries it (cp-compose.js)
    // ── CLI-parity additions ──
    promptHistory: [],        // string[] — prompts typed in this tab (Up/Down recall)
    promptHistoryIdx: -1,     // -1 means not navigating
    viewMode: 'normal',       // 'normal' | 'transcript' | 'focus' (Ctrl+O cycles)
    todos: [],                // current TodoWrite state for sticky widget
    todosVisible: false,
    hookEvents: [],           // recent synthetic hook events for activity strip
    hookStripVisible: false,  // Ctrl+Shift+H toggles
    lastEscAt: 0,             // for Esc+Esc undo detection
    _fileRefs: [],            // @file references captured in the current prompt
    sdkMode: false,           // true once the bridge said hello on this tab's socket (or the tab shows an automation run)
    temporary: false,         // a temporary chat: nothing of it is saved (written by cp/cp-temporary.js, with the two below)
    tempStarted: false,       // its first message was sent: the choice is fixed
    tempEnded: '',            // why it is over ('' while it lives)
    // A new tab starts in the approval mode last picked. Plan and Bypass are per
    // tab, never a new tab's default (an older build stored them).
    permissionMode: ((mode) => (isDefaultableMode(mode) ? mode : 'default'))(storage.getItem(STOR.permissionMode)),
    modeChosen: isDefaultableMode(storage.getItem(STOR.permissionMode)), // false: the user's Claude Code settings pick the starting mode
    bypassChosen: false,      // true: Bypass is this tab's mode because the user picked it (pickMode in cp/cp-permission-model.js)
    planFrom: null,           // in plan mode: what the tab was before it (its pick, or following the settings); leaving without naming a mode goes back there
    modeSeq: 0,               // the number of this tab's latest statement of its mode (saved: it only grows, also across a reload)
    actualMode: '',           // the mode this tab's session last reported (the bridge's fact: shown, never stated)
    mayBypass: false,         // the tab's session may be in Bypass: the tab stated Bypass or a report said so, and no report at or after its latest statement says it is out (saved; the control warns)
    settingsMode: '',         // the mode the session reported while the tab followed the user's settings (shown, never stated)
    runMode: '',              // the mode an automation run shown here reports for itself (information, never this tab's mode)
    toolPolicy: 'full',       // 'full' | 'read-only' | 'no-web' (tools removed from this tab's session)
    session: normalizeSession(null), // /session: fast mode, thinking, limits, directories, plugins, sandbox, …
    accountId: '',            // the Claude account this tab runs under ('' = the default account)
    grantedRules: [],         // permission rules granted from cards in this tab (/permissions shows them)
    slashCommands: [],        // server-provided slash commands (commands_list event)
    agents: new Map(),        // Task tool_use id → agent card entry (runtime only)
    bgTasks: new Map(),       // background Bash tool_use id → task entry (runtime only)
    backgroundWork: [],       // live background tasks the CLI reports (background_tasks_changed, non-ambient)
    tasks: new Map(),         // task_id → task, from task_started / task_progress / task_updated / task_notification
    sessionCrons: [],         // wakeups scheduled for this session (system/session_crons)
    suggestion: '',           // the next prompt the CLI suggests (prompt_suggestion)
    currentActivity: null,    // { verb, at } for the statusline
    mcpServers: [],           // from system/init + mcp_status events
    automationRunId: null,
    automationActive: false,
    automationAwaits: false,  // the run's turn ended asking the user (runAwaitsAnswer): its pill needs you
    automationOwnerId: null,
    releasedRunId: null,      // the ended run this tab showed before the user continued it by hand
  };
}

function createTab(sessionId = null, label = 'New chat', { autoSwitch = true, id = null, deferHistory = false } = {}) {
  if (_tabs.length >= MAX_TABS) return null;
  const tab = newTabState(sessionId, label, id);
  // Create messages div — kept DETACHED until the tab activates. Inactive
  // transcripts used to sit in the document as display:none subtrees; with
  // many tabs that taxes every style recalc and :has() invalidation. All
  // transcript writes are element-scoped, so rendering into a detached
  // element works identically (and skips layout entirely).
  const msgDiv = document.createElement('div');
  msgDiv.className = 'cp-messages';
  msgDiv.dataset.tabId = tab.id;
  msgDiv.style.display = 'none';
  msgDiv.innerHTML = `<div class="cp-empty"><div class="cp-empty-logo">${CLAUDE_ICON}</div><span class="cp-empty-name">Claude</span><span class="cp-empty-hint">Send a message to start</span></div>`;
  tab.messagesEl = msgDiv;
  tab.scrollController = createStickyScrollController(msgDiv, { active: false });
  // Rows far from the screen are skipped by the engine, at their exact size (transcript-rows.js): a long
  // session's thousands of elements are no longer restyled with every change of the page, nor laid out on
  // every frame of a resize. What is on screen, or within a screen of it, is untouched.
  tab.rowWatcher = watchTranscriptRows(msgDiv);
  // Connect WebSocket (every tab, active or not: a restored tab reattaches to the background agents,
  // shells and wakeups its session kept on the server).
  connectTab(tab);
  // Create pill (rendered in shared tray, not inside panel)
  _attachBg(tab);
  tab.pillEl = _createTrayPill(tab);
  _paintTemporary(tab);
  _tabs.push(tab);
  if (autoSwitch) switchTab(_tabs.length - 1);
  // A restored background tab loads its transcript when it is first shown (switchTab), not all at once at panel open.
  if (sessionId && deferHistory) tab._historyDeferred = sessionId;
  if (sessionId && !deferHistory) loadSessionHistory(sessionId, tab.messagesEl);
  renderPills();
  if (autoSwitch) saveTabs();
  return tab;
}

function connectTab(tab) {
  if (tab.closed) return;
  if (tab.ws && (tab.ws.readyState === WebSocket.OPEN || tab.ws.readyState === WebSocket.CONNECTING)) return;
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  // Handlers act on THIS socket only: a dead socket's late error/close/message
  // must not touch the one that replaced it.
  const ws = new WebSocket(`${proto}//${location.host}/ws/claude-skin`);
  tab.ws = ws;
  ws.addEventListener('open', () => {
    if (tab.ws !== ws) return;
    clearTimeout(tab.reconnectTimer);
    _ensureClaudeTerminalAuth(tab);
    connectionOpened(tab); // no statement of the tab's mode was made on this socket yet
    // Reclaim this tab's server session if it outlived the old socket — a turn in
    // flight, a permission card, background agents or a scheduled wakeup. The
    // server answers ok:false when there is nothing to reclaim.
    // (A temporary chat is never asked back: the bridge ended it with its socket.)
    if (tab.sessionId && !tab.automationRunId && reattaches(tab)) {
      tab._reattachExpectRunning = !!(tab._wasRunning || tab.running);
      tab._reattachSentAt = Date.now();
      ws.send(JSON.stringify({ type: 'reattach', windowId: _windowId, sessionId: tab.sessionId }));
    } else if (tab._queueWaits === 'session') {
      // No session to ask after: nothing says the Compact finished.
      _compactQueue.after(tab, 'lost');
    }
  });
  ws.addEventListener('message', (e) => {
    if (tab.ws !== ws) return;
    try { handleTabMsg(tab, JSON.parse(e.data)); } catch (err) { console.error('[claude-panel] handleTabMsg error:', err, e.data?.slice?.(0, 200)); }
  });
  ws.addEventListener('close', () => {
    if (tab.closed || tab.ws !== ws) return;
    // A temporary chat is not kept by the bridge once its socket is gone: it is over, and the tab says so.
    _temporaryOver(tab, 'connection');
    // A drop mid-turn is reclaimed on reconnect, same as a page reload.
    if (tab.running) tab._wasRunning = true;
    // A Compact that was under way can no longer be followed: it holds nothing back.
    tab._compactSentAt = 0;
    // What is queued behind it waits for the reconnect to say whether the session is still there.
    if (tab._queueWaits === 'compact') _compactQueue.after(tab, 'closed');
    tab.reconnectTimer = setTimeout(() => connectTab(tab), 2000);
  });
  ws.addEventListener('error', () => ws.close());
}

// Attach a tab's transcript to the document (idempotent). Counterpart of the
// detach in switchTab's exit path. NOTE: background transcripts are NOT in the
// document — any future code must reach them via tab.messagesEl, never via
// document.querySelector.
function _attachMessagesEl(tab) {
  if (!tab?.messagesEl || tab.messagesEl.isConnected) return;
  _panel?.querySelector('#cp-messages-container')?.appendChild(tab.messagesEl);
}

function switchTab(idx) {
  if (idx < 0 || idx >= _tabs.length) return;
  const prev = activeTab();
  if (prev && prev !== _tabs[idx]) {
    prev.scrollController?.setActive(false);
    // Only when the stored snapshot is behind what the tab shows: writing it serialises the whole transcript
    // and uploads it, inside the click that opens the next session.
    if (_snapshotBehind(prev)) flushSessionSnapshotSave(prev);
    const $input = _panel?.querySelector('#cp-input');
    if ($input) prev.draft = $input.value;
    // Animate out, then hide + DETACH from the document
    prev.messagesEl.classList.remove('cp-tab-enter');
    prev.messagesEl.classList.add('cp-tab-exit');
    const prevEl = prev.messagesEl;
    const token = (prevEl._exitToken = (prevEl._exitToken || 0) + 1);
    const finishExit = () => {
      if (prevEl._exitToken !== token) return; // superseded by a later switch
      prevEl.classList.remove('cp-tab-exit');
      if (prev === activeTab()) return;        // re-activated mid-animation
      prevEl.style.display = 'none';
      if (_tabs.includes(prev) && prevEl.isConnected) prevEl.remove();
    };
    prevEl.addEventListener('animationend', finishExit, { once: true });
    // The animation may never fire (panel hidden, prefers-reduced-motion)
    setTimeout(finishExit, 400);
  }
  _activeTabIdx = idx;
  const tab = activeTab();
  _syncBgView(tab);
  tab.messagesEl._exitToken = (tab.messagesEl._exitToken || 0) + 1; // cancel pending exits
  _attachMessagesEl(tab);
  tab.messagesEl.style.display = '';
  _ensureClaudeTerminalAuth(tab);
  tab.scrollController?.setActive(true);
  tab.messagesEl.classList.remove('cp-tab-exit');
  tab.messagesEl.classList.add('cp-tab-enter');
  tab.messagesEl.addEventListener('animationend', () => {
    tab.messagesEl.classList.remove('cp-tab-enter');
  }, { once: true });
  // Catch up a stream that kept arriving while this tab was hidden — the
  // throttle tick skips rendering for non-active tabs and sets pendingRender.
  if (tab._stream?.pendingRender) {
    tab._stream.pendingRender = false;
    _renderStreamTick(tab);
  }
  // Refresh the thinking timer text (background tabs skip per-tick DOM writes)
  _refreshThinkTimer(tab);
  // Restore draft
  const $input = _panel?.querySelector('#cp-input');
  if ($input) { $input.value = tab.draft || ''; autoResize(); }
  // Update header
  const headerLabel = _panel?.querySelector('.cp-session-label');
  if (headerLabel) headerLabel.textContent = tab.label || 'New chat';
  _updateCostLabel();
  // Update send button state
  const $send = _panel?.querySelector('#cp-send');
  if ($send && $input) {
    if (tab.running) {
      $input.disabled = false;
      _updateSendIcon($send, $input);
    } else {
      $send.classList.remove('abort'); $send.classList.remove('btw'); $send.classList.remove('queue-mode');
      $send.innerHTML = _ICON_SEND;
      $input.disabled = false;
      $send.disabled = !$input.value.trim() && !tab.attachedImages.length && !tab.attachedFiles.length;
    }
  }
  updateAttachBadge();
  // Rebuild image/file preview for this tab
  const preview = _panel?.querySelector('#cp-image-preview');
  if (preview) {
    preview.innerHTML = '';
    tab.attachedImages.forEach((img, i) => addImagePreview(`data:${img.mediaType};base64,${img.base64}`, i));
    tab.attachedFiles.forEach((f, i) => {
      if (f.path) _addPathChip(tab, f.name, f.path, i);
      else addFilePreview(f.name, i);
    });
  }
  // Restore per-tab project/model/effort dropdowns (session isolation)
  const $project = _panel?.querySelector('#cp-project');
  const $model = _panel?.querySelector('#cp-model');
  const $think = _panel?.querySelector('#cp-think-toggle');
  if ($project && tab.project) {
    const items = sessionProjectItems(_projects, tab.project);
    ddPopulate($project, items, tab.project);
    loadBranches(tab.project);
  } else if ($project && !tab.project) {
    const items = sessionProjectItems(_projects, tab.project);
    ddPopulate($project, items, '');
    loadBranches('');
  }
  if ($model) {
    const items = _models.map(m => ({ value: m.id, label: m.label }));
    const modelVal = _resolveModelValue(items, tab.model || _getDefaultModel());
    ddPopulateModels($model, items, modelVal);
    // The unverified fallback list (the CLI not asked yet: /api/claude/config answers at once) never
    // rewrites a tab's model; refreshModels() puts the real list in and settles it.
    if (modelVal && modelVal !== tab.model && _modelsSource !== 'fallback') { tab.model = modelVal; saveTabs(); }
  }
  if ($think && tab.effort) _setEffort($think, tab.effort);
  _syncThinkAvailability();
  // Sync plan toggle
  const $plan = _panel?.querySelector('#cp-plan-toggle');
  if ($plan) $plan.classList.toggle('active', tab.planMode);
  // Sync context gauge
  renderGauge(tab);
  renderPills();
  renderQueue(tab);
  renderTodoWidget(tab);
  renderHookStrip(tab);
  try { renderStatusline(tab); } catch {}
  try { renderBgTray(tab); } catch {}
  try { _renderSuggestion(tab); } catch {}
  _applyViewMode(tab);
  _setCompactingUI(!!tab.compacting);
  populateViewDropdown(_panel?.querySelector('#cp-view'), tab);
  populateModeDropdown(_panel?.querySelector('#cp-mode'), tab);
  _renderAccountMenu();
  _paintTemporary(tab);
  if (tab._historyDeferred && tab._historyDeferred === tab.sessionId && !tab.automationRunId) {
    tab._historyDeferred = false;
    loadSessionHistory(tab.sessionId, tab.messagesEl);
  }
  saveTabs();
}

function closeTab(idx, { detachAutomation = false } = {}) {
  if (idx < 0 || idx >= _tabs.length) return;
  const tab = _tabs[idx];
  if (tab.automationRunId && !detachAutomation) {
    const runId = tab.automationRunId;
    window.dispatchEvent(new CustomEvent('native-loop:dismissed', {
      detail: { runId },
    }));
    // A worker that finished its task is completed; any other run is stopped.
    endWorkerRunOnClose(runId, () => fetch('/api/loop/stop', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ runId, action: 'tab_close' }),
    }).catch(() => {}), { busy: hasLiveBackgroundWork(tab) });
  }
  if (tab.automationRunId) forgetWorkerEnd(tab.automationRunId);
  flushSessionSnapshotSave(tab);
  recordHookEvent(tab, 'SessionEnd', tab.sessionId || '(new)');
  tab.authView?.dispose();
  tab.terminalAuthView?.dispose();
  tab.closed = true;
  tab.titleRequestController?.abort();
  tab.titleRequestController = null;
  clearTimeout(tab.reconnectTimer);
  finishTab(tab, true);
  // Closing a tab ends its session — a turn in flight and background agents
  // included. Without this the server orphans it for a reattach that never comes.
  if (tab.ws?.readyState === WebSocket.OPEN) {
    try { tab.ws.send(JSON.stringify({ type: 'dispose' })); } catch {}
  } else if (tab.sessionId && !tab.automationRunId && !keepsNothing(tab)) {
    // (A temporary chat was ended by the bridge when its socket closed; nothing names it to the server.)
    fetch('/api/sidepanel/kill-session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider: 'claude', windowId: _windowId, sessionId: tab.sessionId }),
    }).catch(() => {});
  }
  if (tab.ws) tab.ws.close();
  // Release session lock
  if (tab.sessionId && !keepsNothing(tab)) _releaseSessionLock(tab.sessionId);
  tab.scrollController?.destroy();
  tab.scrollController = null;
  tab.rowWatcher?.disconnect();
  tab.rowWatcher = null;
  tab.messagesEl.remove();
  try { tab.bg?.dispose({ forget: true }); } catch {}
  if (tab.pillEl) tab.pillEl.remove();
  _tabs.splice(idx, 1);
  if (_tabs.length === 0) {
    _activeTabIdx = -1;
    saveTabs();
    renderPills();
    // Hidden now, never after an await: Back on a worker's card shows the Assistant right after this, and a
    // toggle that read _visible later saw the panel the Assistant had just hidden and showed it again, with a
    // new chat in it (applyClaudeVisibility makes one for a panel with no tab).
    if (_visible) setSidepanelVisible(PANEL_OWNER, false);
    return;
  }
  if (_activeTabIdx === idx) {
    _activeTabIdx = Math.min(idx, _tabs.length - 1);
    switchTab(_activeTabIdx);
  } else if (_activeTabIdx > idx) {
    _activeTabIdx--;
  }
  renderPills();
  saveTabs();
}

const _CP_ICON_SVG = CLAUDE_ICON;

function _createTrayPill(tab) {
  const tray = document.getElementById('term-minimized-tray');
  if (!tray) return null;
  const pill = document.createElement('div');
  pill.className = 'term-minimized-pill cp-session-pill';
  pill.dataset.tabId = tab.id;
  pill.getAutomationRunId = () => tab.automationRunId;
  pill.keepFromAutoClose = () => _autoCloseKeep(tab);
  pill.innerHTML = `
    <span class="cp-pill-ring" aria-hidden="true"><i></i></span>
    <span class="term-minimized-pill-icon">${_CP_ICON_SVG}</span>
    <span class="term-minimized-pill-label">${escH(tab.label)}</span>
    <button class="term-minimized-pill-close" data-tooltip="Close" data-tooltip-pos="top">&times;</button>
  `;
  pill.addEventListener('click', () => {
    const idx = _tabs.indexOf(tab);
    if (idx >= 0) {
      if (!_visible) toggleClaudePanel();
      switchTab(idx);
      focusSidepanel(PANEL_OWNER);
    }
  });
  pill.querySelector('.term-minimized-pill-close').addEventListener('click', (e) => {
    e.stopPropagation();
    const idx = _tabs.indexOf(tab);
    if (idx >= 0) closeTab(idx);
  });
  pill.style.display = 'none'; // Hidden by default; renderPills() controls visibility
  // A pill made after the tab started working (a tray that was not there yet) starts out working too,
  // or needing you.
  paintPillState(pill, tab);
  tray.appendChild(pill);
  return pill;
}

// Coalesce repeated renderPills() calls within a tick into one rAF-batched
// pass — several happen per tab create/close/switch/toggle.
let _renderPillsRaf = 0;
function renderPills() {
  if (_renderPillsRaf) return;
  _renderPillsRaf = requestAnimationFrame(() => {
    _renderPillsRaf = 0;
    _renderPillsNow();
  });
}
function _renderPillsNow() {
  const activeIdx = _activeTabIdx;
  const panelOpen = _visible;
  for (let i = 0; i < _tabs.length; i++) {
    const tab = _tabs[i];
    if (!tab.pillEl?.isConnected) tab.pillEl = _createTrayPill(tab);
    if (!tab.pillEl) continue;
    // Every pass says it again: a re-render never leaves a working tab's pill idle.
    paintPillState(tab.pillEl, tab);
    const isActive = i === activeIdx;
    const shouldShow = !isActive || !panelOpen;
    const wasHidden = tab.pillEl.style.display === 'none';
    tab.pillEl.style.display = shouldShow ? '' : 'none';
    // Animate pill appearing — restart the enter animation by re-adding the
    // class on the next frame instead of forcing a synchronous reflow.
    if (shouldShow && wasHidden) {
      const pillEl = tab.pillEl;
      pillEl.classList.remove('cp-pill-enter');
      requestAnimationFrame(() => {
        pillEl.classList.add('cp-pill-enter');
        pillEl.addEventListener('animationend', () => {
          pillEl.classList.remove('cp-pill-enter');
        }, { once: true });
      });
    }
  }
}

function updatePillLabel(tab) {
  if (!tab.pillEl) return;
  const lbl = tab.pillEl.querySelector('.term-minimized-pill-label');
  if (lbl) lbl.textContent = tab.label;
}

/**
 * A tab works while its turn runs, and also once the turn ended while background work it started
 * still runs (agents, shells, workflows: the CLI's own live list, non-ambient, the statusline's count):
 * the session reports back when they end, so its pill keeps moving, like their cards in the transcript.
 */
function tabWorking(tab) {
  return !!tab?.running || (Array.isArray(tab?.backgroundWork) && tab.backgroundWork.length > 0);
}

/**
 * A tab needs you while its session waits on your answer: a permission, a plan approval or an MCP
 * server's request (the card on screen, and the ones queued behind it), or a question; and, for a
 * dispatched worker, while its turn ended asking you something (the run's outcome: automationAwaits).
 */
function tabNeedsYou(tab) {
  return !!(tab?._activePerm || tab?._permQueue?.length || tab?.pendingAskRequestId || tab?.automationAwaits);
}

/** What a tab's pill says: it needs you > it works > it rests (read for a detached window's pill too). */
function paintPillState(pill, tab) {
  const needsYou = tabNeedsYou(tab);
  pill.classList.toggle('cp-pill-attention', needsYou);
  pill.classList.toggle('cp-pill-running', !needsYou && tabWorking(tab));
  markAutoCloseKeep(pill, _autoCloseKeep(tab));
  // "⟳ N" while background tasks run: a click opens the tab on its Background tasks view.
  paintBgBadge(pill, tab.bg?.counts().running || 0, { t, onClick: () => _openBgFromPill(tab) });
}

/**
 * What the tray's auto-close must leave open (tray-auto-close.js), or '': a temporary chat,
 * whose close ends it for good (it keeps no transcript), and a tab holding an unsent draft (its text, in the
 * composer while the tab is the one on screen, and its attached images and files). The user's X closes both.
 * Also a tab with prompts in its queue that were never sent: a paused queue, one stranded behind another
 * conversation, or the one being taken off it (`_queueSending`). renderQueue repaints the mark at every change.
 */
function _autoCloseKeep(tab) {
  if (!tab) return '';
  if (keepsNothing(tab)) return 'temporary';
  if (tab.queue?.length || tab._queueSending) return 'queue';
  if (tab.bg?.counts().running) return 'background';
  const $input = tab === activeTab() ? _panel?.querySelector('#cp-input') : null;
  return composerHoldsDraft($input ? $input.value : tab.draft, tab.attachedImages, tab.attachedFiles) ? 'draft' : '';
}

// Whether each tab was saved needing you: a change is written at once, for the placeholder a reload
// shows and the pill of a detached window that has not loaded yet (ui-sidepanel-tray.js).
const _needsYouSaved = new WeakMap();
function updatePillRunning(tab) {
  if (tab.pillEl) paintPillState(tab.pillEl, tab);
  const needsYou = tabNeedsYou(tab);
  if ((_needsYouSaved.get(tab) || false) === needsYou) return;
  _needsYouSaved.set(tab, needsYou);
  saveTabs();
}

function saveTabs() {
  try {
    // A temporary tab is never written: not the tab, its label, its queue or its session id.
    // `backgroundWork`: how many background agents and shells it still ran (tabWorking). A tab whose turn
    // ended while they run is working too: after a reload its placeholder says so and the panel loads to ask
    // (ui-sidepanel-tray.js). Never restored: the reattach's live list says what still runs. `needsYou`:
    // a permission or a question waited on the user (tabNeedsYou): its placeholder says so and the panel
    // loads to ask, and the reattach brings the card back.
    const kept = persistableTabs(_tabs, _activeTabIdx);
    const localTabs = kept.tabs.map(t => ({ id: t.id, sessionId: t.sessionId, label: t.label, titleState: t.titleState === 'generating' ? 'default' : (t.titleState || 'default'), sessionCost: t.sessionCost || 0, running: t.running || false, backgroundWork: Array.isArray(t.backgroundWork) ? t.backgroundWork.length : 0, needsYou: tabNeedsYou(t), project: t.project || '', model: t.model || '', effort: t.effort || 'off', planMode: t.planMode || false, ...savedMode(t), toolPolicy: t.toolPolicy || 'full', accountId: t.accountId || '', session: normalizeSession(t.session), transcriptAt: t.transcriptAt || null, planFilePath: t.planFilePath || '', conversation: t.conversation || '', queue: t.queue || [], queuePaused: t.queuePaused || false, automationRunId: t.automationRunId || null, automationActive: !!t.automationActive, automationOwnerId: t.automationOwnerId || null, releasedRunId: t.releasedRunId || null }));
    const localRunIds = new Set(localTabs.map((tab) => tab.automationRunId).filter(Boolean));
    let foreignAutomationTabs = [];
    try {
      const existing = JSON.parse(storage.getItem(STOR.tabs) || '{}');
      foreignAutomationTabs = (Array.isArray(existing?.tabs) ? existing.tabs : []).filter((tab) => (
        tab?.automationRunId
        && tab.automationOwnerId !== nativeLoopWindowId
        && !localRunIds.has(tab.automationRunId)
      ));
    } catch {}
    storage.setItem(STOR.tabs, JSON.stringify({
      tabs: [...localTabs, ...foreignAutomationTabs],
      activeIdx: kept.activeIdx,
    }));
    _updateWindowRegistry();
  } catch {}
}

// ── Window registry: tracks active windows for stale-key cleanup ──
function _updateWindowRegistry() {
  try {
    const raw = storage.getItem(STOR.windowRegistry);
    const reg = raw ? JSON.parse(raw) : {};
    reg[_windowId] = Date.now();
    storage.setItem(STOR.windowRegistry, JSON.stringify(reg));
  } catch {}
}

function _cleanStaleWindows() {
  try {
    const raw = storage.getItem(STOR.windowRegistry);
    const reg = raw ? JSON.parse(raw) : {};
    const STALE_MS = 24 * 60 * 60 * 1000; // 24h
    const now = Date.now();
    for (const [wid, ts] of Object.entries(reg)) {
      if (wid === _windowId) continue;
      if (now - ts > STALE_MS) {
        storage.removeItem(`synabun-claude-panel-tabs-${wid}`);
        delete reg[wid];
      }
    }
    // Sweep unregistered tab keys (legacy entries from before the registry,
    // or windowIds that lost their registry entry somehow). These have no
    // timestamp and no in-flight client — safe to drop.
    for (const k of (storage.keys?.() || [])) {
      if (!k.startsWith('synabun-claude-panel-tabs-')) continue;
      const wid = k.slice('synabun-claude-panel-tabs-'.length);
      if (wid === _windowId) continue;
      if (!(wid in reg)) storage.removeItem(k);
    }
    storage.setItem(STOR.windowRegistry, JSON.stringify(reg));
  } catch {}
}

// Run GC + register current window at module load so stale keys get pruned
// even if the user never opens the Claude panel this session.
function _forkClonedClaudePersistence() {
  try {
    const data = JSON.parse(storage.getItem(STOR.tabs) || '{}');
    if (!Array.isArray(data?.tabs)) return;
    const isForeignActive = (tab) => tab?.automationActive
      && tab?.automationRunId
      && tab.automationOwnerId !== nativeLoopWindowId;
    if (!data.tabs.some(isForeignActive)) return;
    const nextWindowId = crypto.randomUUID();
    const nextTabsKey = `synabun-claude-panel-tabs-${nextWindowId}`;
    const transferable = data.tabs.filter((tab) => !isForeignActive(tab));
    if (transferable.length) {
      storage.setItem(nextTabsKey, JSON.stringify({ activeIdx: data.activeIdx || 0, tabs: transferable }));
    }
    _windowId = nextWindowId;
    STOR.tabs = nextTabsKey;
    sessionStorage.setItem('cp-window-id', nextWindowId);
  } catch {}
}

_forkClonedClaudePersistence();
_cleanStaleWindows();
_updateWindowRegistry();

// Drop runtime-only fields from saved tab payload after a server restart.
// Keep what the Claude CLI can still resume (sessionId, label, project, model)
// and what the user configured for the tab (its Claude account, tool policy,
// permission mode, session settings: a restricted tab must not come back
// unrestricted). Drop transient state that no longer reflects reality (running
// flags, queued prompts, in-flight plan banners, last session cost — re-synced
// on attach). The list of what stays is scrubSavedTab() in cp/cp-restore.js.
function _scrubStaleTabState(key) {
  try {
    const raw = storage.getItem(key);
    if (!raw) return;
    const data = JSON.parse(raw);
    if (!Array.isArray(data?.tabs)) { storage.removeItem(key); return; }
    const scrubbed = data.tabs
      .map((t) => (t.automationActive && t.automationOwnerId !== nativeLoopWindowId ? t : scrubSavedTab(t)))
      .filter((t) => {
        if (t.sessionId) return true;
        const label = String(t.label || '').trim().toLowerCase();
        return label && label !== 'new chat' && label !== 'new session' && label !== 'claude';
      });
    if (!scrubbed.length) { storage.removeItem(key); return; }
    const activeIdx = Math.min(Math.max(Number(data.activeIdx) || 0, 0), scrubbed.length - 1);
    storage.setItem(key, JSON.stringify({ activeIdx, tabs: scrubbed }));
  } catch {
    try { storage.removeItem(key); } catch {}
  }
}

// A restored tab that was working (a turn, a question, background agents or shells) can get live rows
// as soon as its socket reattaches: its transcript loads at once, ahead of them. An idle one waits until
// it is shown (switchTab), so opening the panel does not fetch and render every tab's transcript.
function _loadHistoryIfWorking(tab, saved) {
  if (!tab._historyDeferred || tab._historyDeferred !== tab.sessionId) return;
  if (!(saved?.running || saved?.needsYou || Number(saved?.backgroundWork) > 0)) return;
  tab._historyDeferred = false;
  loadSessionHistory(tab.sessionId, tab.messagesEl);
}

// A tab restored as owned by a live run: the run may have ended while this window was away, and the router
// brings back only recent ended runs (ui-native-loop-router.js reconcileRuns: the last day, ten at most), so
// such a tab would say "owned by a running automation" for good. The run's own record decides: an ended run
// (or one the server no longer keeps) frees the tab (not working, not owned, its pill at rest) and gets its
// end card; a live one is the router's, whose attach does the same when the run ends.
async function _settleRestoredAutomation(tab) {
  const runId = tab?.automationRunId;
  if (!runId) return;
  let run = null;
  try {
    const response = await fetch(`/api/sidepanel-runs/${encodeURIComponent(runId)}`);
    if (response.status === 404) run = { runId, missing: true };
    else if (response.ok) run = (await response.json())?.run || null;
  } catch {}
  if (!run || tab.closed || tab.automationRunId !== runId || tab._automationHydrated) return;
  if (!run.missing && (run.status === 'starting' || run.status === 'running' || run.status === 'suspended')) return;
  tab.automationActive = false;
  tab.automationAwaits = false;
  if (tab.running) finishTab(tab, true); else updatePillRunning(tab);
  if (!run.missing) trackWorkerEnd(run, { apply: (view) => showWorkerEnd(tab, view) });
  if (tab === activeTab()) populateModeDropdown(_panel?.querySelector('#cp-mode'), tab);
  renderPills();
  saveTabs();
}

function restoreTabs() {
  _cleanStaleWindows();
  const pickRestoredTabIdx = (activeIdx) => {
    const pendingId = globalThis.__synabunPendingTab?.provider === 'claude' ? globalThis.__synabunPendingTab.tabId : '';
    const pendingIdx = pendingId ? _tabs.findIndex(t => t.id === pendingId || t.sessionId === pendingId) : -1;
    return pendingIdx >= 0 ? pendingIdx : Math.min(activeIdx || 0, _tabs.length - 1);
  };
  // Try window-scoped tabs first
  try {
    const raw = storage.getItem(STOR.tabs);
    if (raw) {
      const data = JSON.parse(raw);
      if (data.tabs?.length) {
        for (const saved of data.tabs) {
          if (saved.automationActive && saved.automationOwnerId !== nativeLoopWindowId) continue;
          const t = createTab(saved.automationRunId ? null : saved.sessionId, saved.label, { autoSwitch: false, id: saved.id, deferHistory: true });
          if (t && saved.automationRunId) t.sessionId = saved.sessionId || null;
          if (t && saved.sessionCost) t.sessionCost = saved.sessionCost;
          if (t && saved.running && !saved.automationRunId) t._wasRunning = true; // trigger reattach on WS open
          if (t && saved.project) t.project = saved.project;
          if (t) t.titleState = saved.titleState || (saved.sessionId || (saved.label && saved.label !== 'New chat') ? 'manual' : 'default');
          if (t) t.model = saved.model || _getDefaultModel();
          if (t && saved.effort) t.effort = saved.effort;
          // The mode it comes back in (stored planMode without a mode → 'plan'). A
          // saved Bypass only as the user's recorded pick: anything else that says
          // Bypass in storage comes back as a tab that never picked a mode.
          if (t) Object.assign(t, restoredMode(saved, { permissionMode: t.permissionMode, modeChosen: t.modeChosen }));
          if (t && TOOL_POLICIES[saved.toolPolicy]) t.toolPolicy = saved.toolPolicy;
          if (t && saved.session) t.session = normalizeSession(saved.session);
          if (t && typeof saved.accountId === 'string') t.accountId = saved.accountId;
          if (t && saved.transcriptAt) t.transcriptAt = saved.transcriptAt;
          if (t && saved.planFilePath) t.planFilePath = saved.planFilePath;
          if (t && saved.conversation) t.conversation = saved.conversation;
          if (t && saved.queue?.length) t.queue = restoredQueue(t, saved.queue);
          if (t && saved.queuePaused) t.queuePaused = true;
          if (t && saved.automationRunId) t.automationRunId = saved.automationRunId;
          if (t && saved.automationRunId) t.automationActive = !!saved.automationActive;
          if (t && saved.automationRunId) t.automationOwnerId = saved.automationOwnerId || null;
          if (t && saved.releasedRunId && !saved.automationRunId) t.releasedRunId = saved.releasedRunId;
          if (t) _loadHistoryIfWorking(t, saved);
          if (t && saved.automationRunId && saved.automationActive) _settleRestoredAutomation(t);
        }
        if (_tabs.length) {
          switchTab(pickRestoredTabIdx(data.activeIdx));
          return;
        }
      }
    }
  } catch {}
  // Migration: check legacy global key (one-time, only if this window has no saved tabs)
  try {
    const legacyRaw = storage.getItem(STOR.tabsLegacy);
    if (legacyRaw) {
      const data = JSON.parse(legacyRaw);
      if (data.tabs?.length) {
        for (const saved of data.tabs) {
          if (saved.automationActive && saved.automationOwnerId !== nativeLoopWindowId) continue;
          const t = createTab(saved.automationRunId ? null : saved.sessionId, saved.label, { autoSwitch: false, id: saved.id, deferHistory: true });
          if (t && saved.automationRunId) t.sessionId = saved.sessionId || null;
          if (t && saved.sessionCost) t.sessionCost = saved.sessionCost;
          if (t && saved.running && !saved.automationRunId) t._wasRunning = true;
          if (t && saved.project) t.project = saved.project;
          if (t) t.titleState = saved.titleState || (saved.sessionId || (saved.label && saved.label !== 'New chat') ? 'manual' : 'default');
          if (t) t.model = saved.model || _getDefaultModel();
          if (t && saved.effort) t.effort = saved.effort;
          if (t && saved.automationRunId) t.automationRunId = saved.automationRunId;
          if (t && saved.automationRunId) t.automationActive = !!saved.automationActive;
          if (t && saved.automationRunId) t.automationOwnerId = saved.automationOwnerId || null;
          if (t) _loadHistoryIfWorking(t, saved);
        }
        if (_tabs.length) {
          switchTab(pickRestoredTabIdx(data.activeIdx));
          // Don't remove legacy key — other windows may still need it during rollout
          return;
        }
      }
    }
  } catch {}
  // Backward compat: old single-session storage
  const oldSid = storage.getItem(STOR.session);
  if (oldSid) {
    const label = getLabel(oldSid) || oldSid.slice(0, 8) + '...';
    createTab(oldSid, label);
  } else {
    createTab(null, 'New chat');
  }
}

// ── Session lock helpers (client-side) ──
let _heartbeatInterval = null;

function _startHeartbeat() {
  if (_heartbeatInterval) return;
  _heartbeatInterval = setInterval(() => {
    for (const tab of _tabs) {
      if (tab.sessionId && !keepsNothing(tab) && tab.ws?.readyState === WebSocket.OPEN) {
        tab.ws.send(JSON.stringify({ type: 'heartbeat', sessionId: tab.sessionId, windowId: _windowId }));
      }
    }
  }, 15_000); // Every 15s
}

function _stopHeartbeat() {
  if (_heartbeatInterval) { clearInterval(_heartbeatInterval); _heartbeatInterval = null; }
}

async function _checkSessionLock(sessionId) {
  if (!sessionId) return { ok: true };
  try {
    const res = await fetch('/api/claude-skin/session-lock', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'acquire', sessionId, windowId: _windowId }),
    });
    return await res.json();
  } catch { return { ok: true }; } // If server unreachable, allow
}

async function _releaseSessionLock(sessionId) {
  if (!sessionId) return;
  try {
    await fetch('/api/claude-skin/session-lock', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'release', sessionId, windowId: _windowId }),
    });
  } catch {}
}

async function _releaseAllSessionLocks() {
  try {
    await fetch('/api/claude-skin/session-lock', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'release', windowId: _windowId }),
    });
  } catch {}
}

// Release locks when window closes
window.addEventListener('beforeunload', () => {
  flushAllSessionSnapshots();
  _stopHeartbeat();
  // Use sendBeacon for reliable delivery on close
  navigator.sendBeacon(
    '/api/claude-skin/session-lock',
    new Blob([JSON.stringify({ action: 'release', windowId: _windowId })], { type: 'application/json' })
  );
});

window.addEventListener('pagehide', () => {
  flushAllSessionSnapshots();
  flushBlobs({ useBeacon: true });
  // A temporary chat ends with the page: its session is told now, not only by the socket closing.
  for (const t of _tabs) {
    if (keepsNothing(t) && t.ws?.readyState === WebSocket.OPEN) { try { t.ws.send(JSON.stringify({ type: 'dispose' })); } catch {} }
  }
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { flushAllSessionSnapshots(); flushBlobs(); }
});

// Re-sync UI state when window regains focus (catches stale running states from background tabs)
window.addEventListener('focus', () => {
  if (!_panel) return;
  // Check EVERY tab, not just the active one — a background tab's WS can die
  // while the window is unfocused (browsers throttle background timers, so
  // its reconnect timer may not have fired yet either).
  for (const t of _tabs) {
    if (t.closed || !t.ws) continue;
    if (t.ws.readyState <= WebSocket.OPEN) continue; // connecting or open — fine
    // Kick reconnection now instead of waiting out a throttled timer. A running
    // tab reattaches to its turn, which the server kept going; the reattach
    // result finishes the tab only if the turn is really gone.
    if (t.running) t._wasRunning = true;
    clearTimeout(t.reconnectTimer);
    connectTab(t);
  }
  const tab = activeTab();
  if (!tab) return;
  // Re-sync input disabled state with current tab
  const $input = _panel?.querySelector('#cp-input');
  const $send = _panel?.querySelector('#cp-send');
  if ($input && $send) {
    $input.disabled = tab.running;
    if (!tab.running) {
      $send.classList.remove('abort');
      $send.innerHTML = '<svg viewBox="0 0 24 24"><path d="M5 12h14" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"/><path d="M12 5l7 7-7 7" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" fill="none"/></svg>';
      $send.disabled = !$input.value.trim() && !tab.attachedImages.length && !tab.attachedFiles.length;
    }
  }
});

// ── Session selector helpers ──
const LABEL_PREFIX = 'synabun-session-label:';
const ARCHIVE_PREFIX = 'synabun-session-archived:';
function getLabel(id) { try { return storage.getItem(LABEL_PREFIX + id) || ''; } catch { return ''; } }
function isArchived(id) { try { return storage.getItem(ARCHIVE_PREFIX + id) === '1'; } catch { return false; } }
function setArchived(id, val) { try { if (val) storage.setItem(ARCHIVE_PREFIX + id, '1'); else storage.removeItem(ARCHIVE_PREFIX + id); } catch {} }
function cleanPrompt(raw) { return (raw || '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim(); }
function relDate(d) {
  const ms = Date.now() - new Date(d).getTime();
  const m = Math.floor(ms / 60000), h = Math.floor(ms / 3600000), dy = Math.floor(ms / 86400000);
  if (m < 1) return 'now'; if (m < 60) return m + 'm ago'; if (h < 24) return h + 'h ago'; if (dy < 30) return dy + 'd ago';
  return Math.floor(dy / 30) + 'mo ago';
}
function timeGroup(d) {
  const now = new Date(), dt = new Date(d);
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const diff = today - new Date(dt.getFullYear(), dt.getMonth(), dt.getDate());
  if (diff <= 0) return 'Today'; if (diff <= 86400000) return 'Yesterday';
  if (diff <= 604800000) return 'This Week'; return 'Older';
}
function trunc(s, n) { return s.length > n ? s.slice(0, n) + '...' : s; }
function fmtDate(d) { if (!d) return ''; const dt = new Date(d); if (isNaN(dt)) return ''; return dt.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) + ' at ' + dt.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }); }
function escH(s) { return escapeHtml(s); }

// ── Session menu state ──
let _cpSessSearch = '';
let _cpSessDebounce = null;
let _cpSessOffset = 0;
let _cpSessSessions = [];   // accumulated sessions (flat, with projectPath)
let _cpSessTotal = 0;
let _cpSessLoading = false;
let _cpSessBranch = '';      // '' = all
let _cpSessTag = '';         // '' = all (the CLI's session tag)
let _cpSessHideEmpty = false;
let _cpSessShowArchived = false;
let _cpSessObserver = null;
let _cpSessProject = '';     // current project filter
const CP_SESS_PAGE = 20;

function cpSessApplyFilters(sessions) {
  return sessions.filter(s => {
    if (s.deleted) return false;
    if (!_cpSessShowArchived && isArchived(s.sessionId)) return false;
    if (_cpSessHideEmpty && s.messageCount === 0 && !getLabel(s.sessionId)) return false;
    if (_cpSessBranch && (s.gitBranch || '') !== _cpSessBranch) return false;
    if (_cpSessTag && (s.tag || '') !== _cpSessTag) return false;
    // Client-side label search (server already filtered firstPrompt/branch/sessionId)
    if (_cpSessSearch) {
      const q = _cpSessSearch.toLowerCase();
      const label = getLabel(s.sessionId).toLowerCase();
      if (label && label.includes(q)) return true;
      // Server already matched on firstPrompt/branch/sessionId, so keep it
    }
    return true;
  });
}

// The tag filter lists the tags among the loaded sessions; hidden while there are none.
function _cpSessSyncTagFilter(menu) {
  const select = menu?.querySelector('.cp-sess-tag-select');
  if (!select) return;
  const tags = collectTags(_cpSessSessions);
  if (_cpSessTag && !tags.includes(_cpSessTag)) _cpSessTag = '';
  select.innerHTML = '<option value="">All tags</option>';
  for (const t of tags) {
    const opt = document.createElement('option');
    opt.value = t;
    opt.textContent = `#${t}`;
    select.appendChild(opt);
  }
  select.value = _cpSessTag;
  select.style.display = tags.length ? '' : 'none';
}

function cpSessCollectBranches(sessions) {
  const set = new Set();
  for (const s of sessions) { if (s.gitBranch) set.add(s.gitBranch); }
  return [...set].sort();
}

function cpSessRenderItem(s, projectPath, menu) {
  // The name given here, else the title the CLI holds (set with /rename or in a
  // terminal), else the first prompt.
  const label = getLabel(s.sessionId) || cleanPrompt(sessionListLabel(s)) || 'Empty session';
  const active = s.sessionId === activeTab()?.sessionId ? ' active' : '';
  const archived = isArchived(s.sessionId);
  const archivedClass = archived ? ' cp-sess-item--archived' : '';

  const item = document.createElement('div');
  item.className = `cp-sess-item${active}${archivedClass}`;
  item.dataset.sid = s.sessionId;
  item.dataset.cwd = projectPath;

  // Tooltip: full title + date, positioned left of the dropdown
  if (label && label !== 'Empty session') {
    const dateStr = fmtDate(s.modified || s.created);
    item.setAttribute('data-tooltip', dateStr ? label + '\n' + dateStr : label);
    item.setAttribute('data-tooltip-pos', 'left');
  }

  // The title, the tag, the branch and the id are the session's: `row` holds
  // them escaped for text and for quoted attributes (sessionRowParts() in
  // cp/cp-sessions.js). Nothing else of the session goes into this markup.
  const row = sessionRowParts({
    label: trunc(label, 60),
    sessionId: s.sessionId,
    tag: s.tag,
    branch: s.gitBranch,
    messageCount: s.messageCount,
    when: relDate(s.modified || s.created),
  });

  const archiveBtnHtml = archived
    ? `<button class="cp-sess-unarchive-btn" data-sid="${row.sid}" title="Unarchive">&#x21A9;</button>`
    : `<button class="cp-sess-archive-btn" data-sid="${row.sid}" title="Archive">&#x2716;</button>`;

  // Fork and Delete call routes a server that was not restarted does not have:
  // they show only once a connected server advertises `session_ops`.
  const sessionOps = sessionOpsSupported(_tabs);
  item.innerHTML = `
    <div class="cp-sess-prompt">${row.label}</div>
    ${archiveBtnHtml}
    <button class="cp-sess-rename" data-sid="${row.sid}" title="Rename">&#x270E;</button>
    ${sessionOps ? `<button class="cp-sess-rename cp-sess-tag-btn" title="${row.tagTitle}">#</button>
    <button class="cp-sess-rename cp-sess-fork" title="Fork: continue a copy in a new tab">&#x2442;</button>
    <button class="cp-sess-rename cp-sess-delete" title="Delete this session for good">&#x1F5D1;</button>` : ''}
    <div class="cp-sess-meta">${row.meta}</div>
  `;

  // Fork: a copy of the whole session, opened in a new tab.
  item.querySelector('.cp-sess-fork')?.addEventListener('click', (e) => {
    e.stopPropagation();
    const title = forkTitle(label);
    forkClaudeSession(s.sessionId, { title, project: projectPath }).then((r) => {
      storage.setItem(LABEL_PREFIX + r.sessionId, title);
      menu.classList.remove('open');
      const t = createTab(r.sessionId, title);
      if (t) { t.project = projectPath; saveTabs(); }
    }).catch((err) => { const t = activeTab(); if (t) appendStatus(t, `Could not fork the session: ${err.message}`); });
  });

  // Tag: a word the CLI keeps with the session (`claude --resume` shows it too).
  item.querySelector('.cp-sess-tag-btn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    const next = prompt('Tag for this session (empty to clear):', s.tag || '');
    if (next === null) return;
    tagClaudeSession(s.sessionId, next, projectPath).then((r) => {
      s.tag = r.tag || '';
      // Re-render the list: the chip, the tooltip and the tag filter follow.
      const listEl = menu.querySelector('.cp-sess-list');
      if (listEl) { listEl.innerHTML = ''; cpSessRenderItems(cpSessApplyFilters(_cpSessSessions), listEl, menu); }
      _cpSessSyncTagFilter(menu);
    }).catch((err) => { const t = activeTab(); if (t) appendStatus(t, `Could not tag the session: ${err.message}`); });
  });

  // Delete: irreversible, so the first click only arms it.
  const delBtn = item.querySelector('.cp-sess-delete');
  delBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    if (_tabs.some(t => t.sessionId === s.sessionId)) { const t = activeTab(); if (t) appendStatus(t, 'This session is open in a tab. Close the tab before deleting it.'); return; }
    if (!delBtn.classList.contains('cp-sess-delete-armed')) {
      delBtn.classList.add('cp-sess-delete-armed');
      delBtn.textContent = 'Delete?';
      delBtn.title = 'Click again to delete the transcript for good. This cannot be undone.';
      setTimeout(() => { if (delBtn.isConnected) { delBtn.classList.remove('cp-sess-delete-armed'); delBtn.innerHTML = '&#x1F5D1;'; } }, 4000);
      return;
    }
    deleteClaudeSession(s.sessionId, projectPath).then((r) => {
      // The transcript is gone; what SynaBun could not drop of its own records is said.
      if (r?.warning) { const t = activeTab(); if (t) appendWarn(t, r.warning); }
      try { storage.removeItem(LABEL_PREFIX + s.sessionId); } catch {}
      // The server drops its records of the session (cost row, indexed chunks,
      // list cache, stored snapshot); this page forgets its copy of the snapshot.
      try { delete _sessionSnapshots[s.sessionId]; deleteBlob('claude-snapshots', s.sessionId); } catch {}
      item.remove();
    }).catch((err) => { const t = activeTab(); if (t) appendStatus(t, `Could not delete the session: ${err.message}`); });
  });

  // Click to resume
  item.addEventListener('click', () => {
    if (item.querySelector('.cp-rename-input')) return;
    if (s.deleted) return;
    const sid = item.dataset.sid;
    const clickLabel = item.querySelector('.cp-sess-prompt')?.textContent || 'Resumed';
    selectSession(sid, clickLabel);
    const $project = _panel?.querySelector('#cp-project');
    if ($project && item.dataset.cwd) {
      ddPopulate($project, sessionProjectItems(_projects, item.dataset.cwd), item.dataset.cwd);
      storage.setItem(STOR.project, item.dataset.cwd);
      const tab = activeTab();
      if (tab) { tab.project = item.dataset.cwd; saveTabs(); }
      loadBranches(item.dataset.cwd);
    }
    menu.classList.remove('open');
  });

  // Archive / unarchive
  const archBtn = item.querySelector('.cp-sess-archive-btn, .cp-sess-unarchive-btn');
  archBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    setArchived(s.sessionId, !archived);
    item.remove();
  });

  // Rename
  const renBtn = item.querySelector('.cp-sess-rename');
  renBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    const sid = renBtn.dataset.sid;
    const promptEl = item.querySelector('.cp-sess-prompt');
    if (!promptEl) return;
    const currentName = getLabel(sid) || promptEl.textContent;
    const input = document.createElement('input');
    input.type = 'text'; input.value = currentName;
    input.className = 'cp-rename-input';
    input.placeholder = 'Session name...';
    input.addEventListener('click', (e) => e.stopPropagation());
    input.addEventListener('mousedown', (e) => e.stopPropagation());
    input.addEventListener('dblclick', (e) => e.stopPropagation());
    promptEl.textContent = '';
    promptEl.appendChild(input);
    renBtn.style.display = 'none';
    input.focus(); input.select();

    let committed = false;
    function commit() {
      if (committed) return;
      committed = true;
      const val = input.value.trim();
      input.remove();
      if (val === currentName.trim()) {
        promptEl.textContent = currentName;
        renBtn.style.display = '';
        return;
      }
      if (val) {
        storage.setItem(LABEL_PREFIX + sid, val);
        promptEl.textContent = trunc(val, 60);
        // A name the user typed is also the session's title for the CLI, on a
        // server that has the route (the name is kept here either way).
        if (sessionOpsSupported(_tabs)) writeSessionTitle(sid, val, item.dataset.cwd);
      } else {
        storage.removeItem(LABEL_PREFIX + sid);
        promptEl.textContent = currentName;
      }
      renBtn.style.display = '';
      const curTab = activeTab();
      if (curTab && sid === curTab.sessionId) {
        if (val) markClaudeSessionTitleManual(curTab);
        const headerLabel = _panel?.querySelector('.cp-session-label');
        if (headerLabel) headerLabel.textContent = val || currentName;
        curTab.label = val || currentName;
        updatePillLabel(curTab);
        saveTabs();
      }
    }
    input.addEventListener('blur', commit);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); input.blur(); }
      if (e.key === 'Escape') { input.value = currentName; input.blur(); }
    });
  });

  return item;
}

function cpSessRenderItems(sessions, listEl, menu) {
  let lastGroup = '';
  for (const s of sessions) {
    const group = timeGroup(s.modified || s.created);
    if (group !== lastGroup) {
      lastGroup = group;
      const groupEl = document.createElement('div');
      groupEl.className = 'cp-sess-group';
      groupEl.textContent = group;
      listEl.appendChild(groupEl);
    }
    listEl.appendChild(cpSessRenderItem(s, s._projectPath, menu));
  }
}

// A search looks in three places: the conversations' text (full-text and
// semantic), the list's own fields (first prompt, branch, the CLI's title and
// tag) and the names given in this panel, which only this page knows. They are
// merged, so a title the list shows is always found by typing it.
async function _cpSessSearchAll(q) {
  const project = _cpSessProject || undefined;
  const flat = (d) => (d?.projects || []).flatMap(p => (p.sessions || []).map(s => ({ ...s, _projectPath: p.path })));
  const [ranked, listed] = await Promise.all([
    searchSessions({ q, provider: 'claude-code', project, limit: 100 }).then(flat).catch(() => []),
    fetchClaudeSessions({ search: q, project, limit: 100 }).then(flat).catch(() => []),
  ]);
  // Sessions named here that neither search returned: the list route finds a
  // session by its id.
  const have = new Set([...ranked, ...listed].map(s => s.sessionId));
  const keys = typeof storage.keys === 'function' ? storage.keys() : [];
  const labels = keys.filter(k => k.startsWith(LABEL_PREFIX)).map((k) => { const id = k.slice(LABEL_PREFIX.length); return [id, getLabel(id)]; });
  const missing = labelledSessionIds(labels, q).filter(id => !have.has(id));
  const named = (await Promise.all(missing.map(id =>
    fetchClaudeSessions({ search: id, project, limit: 5 }).then(d => flat(d).find(s => s.sessionId === id) || null).catch(() => null)
  ))).filter(Boolean);
  const sessions = mergeSessionSearch(q, { ranked, listed: [...listed, ...named], labelOf: getLabel });
  if (!sessions.length) return { projects: [] };
  return { projects: [{ path: sessions[0]._projectPath, total: sessions.length, sessions }] };
}

async function cpSessLoadBatch(menu, listEl, refresh = false) {
  if (_cpSessLoading) return;
  _cpSessLoading = true;
  const sentinel = menu.querySelector('.cp-sess-sentinel');
  if (sentinel) sentinel.innerHTML = '<div class="cp-sess-sentinel-spinner"></div>';

  try {
    const opts = { limit: CP_SESS_PAGE, offset: _cpSessOffset, project: _cpSessProject || undefined };
    if (_cpSessSearch) opts.search = _cpSessSearch;
    if (refresh) opts.refresh = true;
    // Full-body hybrid (FTS5 + semantic) search when user types a query —
    // falls back to fetchClaudeSessions for the plain paginated list.
    let data;
    if (_cpSessSearch && _cpSessSearch.trim().length >= 2 && _cpSessOffset === 0) {
      data = await _cpSessSearchAll(_cpSessSearch.trim());
    } else {
      data = await fetchClaudeSessions(opts);
    }
    const proj = data?.projects?.[0];
    if (!proj) {
      if (_cpSessOffset === 0 && listEl) listEl.innerHTML = '<div class="cp-sess-loading">no sessions found</div>';
      if (sentinel) sentinel.remove();
      _cpSessLoading = false;
      return;
    }

    _cpSessTotal = proj.total || 0;
    const newSessions = (proj.sessions || []).map(s => ({ ...s, _projectPath: s._projectPath || proj.path }));
    _cpSessSessions.push(...newSessions);
    _cpSessOffset += newSessions.length;

    // Collect branches for filter (from all loaded sessions)
    const branches = cpSessCollectBranches(_cpSessSessions);
    const branchSelect = menu.querySelector('.cp-sess-branch-select');
    if (branchSelect) {
      const prevVal = branchSelect.value;
      // A branch name is the repository's: options are built as elements.
      fillSelectOptions(branchSelect, [{ value: '', label: 'All branches' }, ...branches.map(b => ({ value: b, label: b }))]);
      branchSelect.value = prevVal;
      branchSelect.style.display = branches.length ? '' : 'none';
    }
    _cpSessSyncTagFilter(menu);

    const filtered = cpSessApplyFilters(newSessions);
    cpSessRenderItems(filtered, listEl, menu);

    // Update sentinel
    if (_cpSessOffset >= _cpSessTotal) {
      if (sentinel) sentinel.innerHTML = _cpSessSessions.length > CP_SESS_PAGE
        ? '<div class="cp-sess-no-more">all sessions loaded</div>' : '';
    } else if (sentinel) {
      sentinel.innerHTML = '';
    }
  } catch (err) {
    console.error('[cp-sess] Load failed:', err);
    if (sentinel) sentinel.innerHTML = '<div class="cp-sess-no-more">failed to load</div>';
  }
  _cpSessLoading = false;
}

async function renderSessionMenu() {
  const menu = _panel?.querySelector('#cp-session-menu');
  if (!menu) return;

  // Determine current project
  const $project = _panel?.querySelector('#cp-project');
  _cpSessProject = ddGetValue($project) || '';

  // Reset pagination state
  _cpSessOffset = 0;
  _cpSessSessions = [];
  _cpSessTotal = 0;

  // Disconnect old observer
  if (_cpSessObserver) { _cpSessObserver.disconnect(); _cpSessObserver = null; }

  // Build skeleton: search + filters + new chat + list + sentinel
  menu.innerHTML = '';

  // ── Search bar ──
  const searchEl = document.createElement('div');
  searchEl.className = 'cp-sess-search';
  searchEl.innerHTML = `
    <div class="cp-sess-search-row">
      <div class="cp-sess-search-wrap">
        <svg class="cp-sess-search-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
        <input type="text" class="cp-sess-search-input" placeholder="Search sessions..." value="${escH(_cpSessSearch)}" autocomplete="off" spellcheck="false">
      </div>
      <button class="cp-sess-refresh-btn" title="Refresh">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="14" height="14"><path d="M21 2v6h-6"/><path d="M3 12a9 9 0 0 1 15-6.7L21 8"/><path d="M3 22v-6h6"/><path d="M21 12a9 9 0 0 1-15 6.7L3 16"/></svg>
      </button>
    </div>
    <div class="cp-sess-filters">
      <select class="cp-sess-branch-select" style="display:none"><option value="">All branches</option></select>
      <select class="cp-sess-branch-select cp-sess-tag-select" style="display:none"><option value="">All tags</option></select>
      <div class="cp-sess-filter-pill${_cpSessHideEmpty ? ' active' : ''}" data-filter="empty">Hide empty</div>
      <div class="cp-sess-filter-pill${_cpSessShowArchived ? ' active' : ''}" data-filter="archived">Archived</div>
    </div>
  `;
  menu.appendChild(searchEl);

  // ── New chat button ──
  const newBtn = document.createElement('div');
  newBtn.className = 'cp-sess-new';
  newBtn.textContent = '+ New chat';
  newBtn.addEventListener('click', () => { selectSession(null, 'New chat'); menu.classList.remove('open'); });
  menu.appendChild(newBtn);

  // ── Session list ──
  const listEl = document.createElement('div');
  listEl.className = 'cp-sess-list';
  menu.appendChild(listEl);

  // ── Sentinel for infinite scroll ──
  const sentinel = document.createElement('div');
  sentinel.className = 'cp-sess-sentinel';
  sentinel.innerHTML = '<div class="cp-sess-sentinel-spinner"></div>';
  menu.appendChild(sentinel);

  // ── Wire search ──
  const searchInput = searchEl.querySelector('.cp-sess-search-input');
  searchInput.addEventListener('input', () => {
    clearTimeout(_cpSessDebounce);
    _cpSessDebounce = setTimeout(() => {
      _cpSessSearch = searchInput.value.trim();
      _cpSessOffset = 0;
      _cpSessSessions = [];
      listEl.innerHTML = '';
      sentinel.innerHTML = '<div class="cp-sess-sentinel-spinner"></div>';
      cpSessLoadBatch(menu, listEl);
    }, 300);
  });
  searchInput.addEventListener('click', (e) => e.stopPropagation());
  searchInput.addEventListener('keydown', (e) => e.stopPropagation());
  requestAnimationFrame(() => searchInput.focus());

  // ── Wire refresh ──
  const refreshBtn = searchEl.querySelector('.cp-sess-refresh-btn');
  refreshBtn.addEventListener('click', async (e) => {
    e.stopPropagation();
    refreshBtn.classList.add('spinning');
    _cpSessOffset = 0;
    _cpSessSessions = [];
    listEl.innerHTML = '';
    sentinel.innerHTML = '<div class="cp-sess-sentinel-spinner"></div>';
    await cpSessLoadBatch(menu, listEl, true);
    refreshBtn.classList.remove('spinning');
  });

  // ── Wire filters ──
  const branchSelect = searchEl.querySelector('.cp-sess-branch-select');
  branchSelect.addEventListener('change', () => {
    _cpSessBranch = branchSelect.value;
    // Re-render from accumulated sessions (client-side filter)
    listEl.innerHTML = '';
    const filtered = cpSessApplyFilters(_cpSessSessions);
    cpSessRenderItems(filtered, listEl, menu);
  });
  branchSelect.addEventListener('click', (e) => e.stopPropagation());
  const tagSelect = searchEl.querySelector('.cp-sess-tag-select');
  tagSelect?.addEventListener('change', () => {
    _cpSessTag = tagSelect.value;
    listEl.innerHTML = '';
    cpSessRenderItems(cpSessApplyFilters(_cpSessSessions), listEl, menu);
  });
  tagSelect?.addEventListener('click', (e) => e.stopPropagation());

  searchEl.querySelectorAll('.cp-sess-filter-pill').forEach(pill => {
    pill.addEventListener('click', (e) => {
      e.stopPropagation();
      const filter = pill.dataset.filter;
      if (filter === 'empty') {
        _cpSessHideEmpty = !_cpSessHideEmpty;
        pill.classList.toggle('active', _cpSessHideEmpty);
      } else if (filter === 'archived') {
        _cpSessShowArchived = !_cpSessShowArchived;
        pill.classList.toggle('active', _cpSessShowArchived);
      }
      // Re-render from accumulated sessions
      listEl.innerHTML = '';
      const filtered = cpSessApplyFilters(_cpSessSessions);
      cpSessRenderItems(filtered, listEl, menu);
    });
  });

  // ── Load first batch ──
  await cpSessLoadBatch(menu, listEl);

  // ── Setup IntersectionObserver for infinite scroll ──
  _cpSessObserver = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (entry.isIntersecting && !_cpSessLoading && _cpSessOffset < _cpSessTotal) {
        cpSessLoadBatch(menu, listEl);
      }
    }
  }, { root: menu, threshold: 0.1 });
  _cpSessObserver.observe(sentinel);
}

async function selectSession(sid, label) {
  const tab = activeTab();
  if (!tab) return;
  // If current tab is running — or its background agents are — spawn a new tab
  // instead of killing the running session
  const inNewTab = () => {
    if (_tabs.length >= MAX_TABS) {
      appendStatus(tab, 'Max tabs reached — close a tab first.');
      return;
    }
    createTab(sid, label || 'New chat');
  };
  if (tab.running || tab.backgroundWork?.length) { inNewTab(); return; }
  // A Compact under way in the tab counts the same (cp-compose.js): the tab and
  // its queue stay with their conversation.
  if (compactHolds(tab)) { inNewTab(); return; }
  // A temporary chat that has started is never replaced by a session picked in
  // the menu: it could not be come back to. (New chat does leave it: that is
  // the user ending it.)
  if (sid && tab.tempStarted && temporaryBlocks(tab, 'resume')) { appendStatus(tab, temporaryBlocks(tab, 'resume')); inNewTab(); return; }
  // Check lock before selecting an existing session
  if (sid) {
    const lock = await _checkSessionLock(sid);
    if (!lock.ok) {
      appendStatus(tab, `Session is active in another window. Close it there first, or force-take.`);
      return;
    }
  }
  // Release previous session lock if switching
  // (A temporary chat took no lock and keeps no snapshot: no request names its session.)
  if (tab.sessionId && tab.sessionId !== sid && !keepsNothing(tab)) {
    // Save the outgoing session first, as switchTab does for the tab it leaves —
    // otherwise its last turn, usage and context window never reach its snapshot.
    flushSessionSnapshotSave(tab);
    _releaseSessionLock(tab.sessionId);
  }
  tab.titleRequestController?.abort();
  tab.titleRequestController = null;
  tab.titleRequestId = null;
  // Another conversation: what is queued in this tab was typed for the one it leaves, and is never sent here.
  // (What was known of the old session's mode is not about the next one. The tab's own mode stays.)
  if (!sid || sid !== tab.sessionId) sessionForgotten(tab);
  if (!sid || sid !== tab.sessionId) { tab.conversation = newConversation(); _compactQueue.drop(tab); }
  tab.sessionId = sid;
  // The tab leaves its temporary chat: the bridge is told to end the session now rather than with the
  // next message, and the tab becomes what a new tab is. Nothing of the conversation stays on it, and
  // its socket ends with it: the next conversation gets a socket of its own, so nothing the old one
  // still delivers (the rest of an interrupted turn) reaches this tab.
  const wasTemporary = leaveTemporary(tab);
  if (wasTemporary) {
    _afterTemporary(tab, sid, label);
    connectTab(tab);
  }
  tab.pendingLabel = null;
  tab.sessionCost = 0;
  tab.currentMsgEl = null;
  tab.currentMsgId = null;
  tab.label = label || 'New chat';
  tab.titleState = sid || (tab.label && tab.label !== 'New chat') ? 'manual' : 'default';
  tab.usage = { inputTokens: 0, outputTokens: 0, cacheRead: 0, cacheWrite: 0 };
  tab.contextWindow = 0;
  tab.mainModel = null;
  tab._modelChangedMidTurn = false;
  tab.compacting = false;
  tab._compactSentAt = 0;
  _setCompactingUI(false);
  tab.turns = 0;
  if (tab.queue.length) { tab.queueExpanded = true; renderQueue(tab); } // shown, marked as not sent
  _updateCostLabel();
  _paintMode(tab);
  renderGauge(tab);
  updatePillLabel(tab);
  const btn = _panel?.querySelector('.cp-session-label');
  if (btn) btn.textContent = tab.label;
  tab.messagesEl.innerHTML = `<div class="cp-empty"><div class="cp-empty-logo">${CLAUDE_ICON}</div><span class="cp-empty-name">Claude</span><span class="cp-empty-hint">Send a message to start</span></div>`;
  // (The scroll controller of a temporary chat went with it: the next conversation gets its own, made
  // once the old transcript is out of the conversation area, so it never watches a row of it.)
  if (wasTemporary) tab.scrollController = createStickyScrollController(tab.messagesEl, { active: tab === activeTab() });
  _paintTemporary(tab);
  if (sid) {
    loadSessionHistory(sid, tab.messagesEl);
    // Restore session cost from server
    fetch(`/api/claude-skin/cost/session/${sid}`).then(r => r.json()).then(data => {
      if (typeof data.cost === 'number' && data.cost > 0) {
        tab.sessionCost = data.cost;
        if (tab === activeTab()) _updateCostLabel();
        saveTabs();
      }
    }).catch(() => {});
  }
  // (After a temporary chat the composer, its previews and the tab's widgets still showed the conversation it left: they are drawn again from the tab.)
  if (wasTemporary && tab === activeTab()) switchTab(_activeTabIdx);
  saveTabs();
}

function markClaudeSessionTitleManual(tab) {
  if (!tab) return;
  tab.titleRequestController?.abort();
  tab.titleRequestController = null;
  tab.titleRequestId = null;
  tab.titleState = 'manual';
}

function requestClaudeSessionTitle(tab, prompt, { cwd, model, effort, paths, hasImages } = {}) {
  // A temporary chat gets no title: the request would send its prompt to be summarised.
  if (keepsNothing(tab)) return;
  if (!tab || tab.closed || tab.automationActive || tab.turns > 0 || tab.titleState !== 'default') return;
  const requestId = crypto.randomUUID();
  const controller = new AbortController();
  tab.titleState = 'generating';
  tab.titleRequestId = requestId;
  tab.titleRequestController = controller;
  saveTabs();

  requestGeneratedSessionTitle({
    provider: 'claude-code',
    prompt,
    cwd,
    model,
    effort,
    paths,
    hasImages,
  }, { signal: controller.signal }).then(({ title }) => {
    if (!title || tab.closed || !_tabs.includes(tab)) return;
    if (tab.titleState !== 'generating' || tab.titleRequestId !== requestId) return;
    tab.titleState = 'auto';
    tab.titleRequestId = null;
    tab.titleRequestController = null;
    tab.pendingLabel = tab.sessionId ? null : title;
    tab.label = title;
    if (tab.sessionId && !keepsNothing(tab)) storage.setItem(LABEL_PREFIX + tab.sessionId, title);
    updatePillLabel(tab);
    if (tab === activeTab()) {
      const headerLabel = _panel?.querySelector('.cp-session-label');
      if (headerLabel && !headerLabel.querySelector('.cp-rename-input')) headerLabel.textContent = title;
    }
    saveTabs();
  }).finally(() => {
    if (tab.titleRequestId !== requestId) return;
    tab.titleRequestController = null;
  });
}

function renameSession(sid, currentLabel) {
  // (A temporary chat has no name.)
  if (temporaryBlocks(activeTab(), 'rename')) { appendStatus(activeTab(), temporaryBlocks(activeTab(), 'rename')); return; }
  const btn = _panel?.querySelector('.cp-session-label');
  if (!btn) return;

  // If already renaming, just refocus the existing input
  const existing = btn.querySelector('.cp-rename-input');
  if (existing) {
    existing.focus();
    existing.select();
    return;
  }

  const input = document.createElement('input');
  input.type = 'text';
  input.value = currentLabel || '';
  input.className = 'cp-rename-input';
  input.placeholder = 'Session name...';
  // Prevent clicks on input from bubbling to session button (which toggles menu)
  input.addEventListener('click', (e) => e.stopPropagation());
  input.addEventListener('mousedown', (e) => e.stopPropagation());
  input.addEventListener('dblclick', (e) => e.stopPropagation());
  btn.textContent = '';
  btn.appendChild(input);
  input.focus();
  input.select();

  let committed = false;
  function commit() {
    if (committed) return;
    committed = true;
    const val = input.value.trim();
    input.remove();
    const tab = activeTab();
    const effectiveSid = sid || tab?.sessionId;
    if (val === String(currentLabel || '').trim()) {
      btn.textContent = currentLabel || (effectiveSid ? effectiveSid.slice(0, 8) + '...' : 'New chat');
      return;
    }
    if (val) {
      markClaudeSessionTitleManual(tab);
      if (effectiveSid && !keepsNothing(tab)) { storage.setItem(LABEL_PREFIX + effectiveSid, val); if (sessionActionsAvailable(tab)) writeSessionTitle(effectiveSid, val, tab?.project); }
      else if (tab) tab.pendingLabel = val;
      btn.textContent = val;
    } else {
      if (effectiveSid) storage.removeItem(LABEL_PREFIX + effectiveSid);
      else if (tab) tab.pendingLabel = null;
      if (tab && tab.turns === 0 && tab.titleState !== 'generating') tab.titleState = 'default';
      btn.textContent = effectiveSid ? (getLabel(effectiveSid) || effectiveSid.slice(0, 8) + '...') : 'New chat';
    }
    if (tab) {
      tab.label = btn.textContent;
      updatePillLabel(tab);
      saveTabs();
    }
  }
  input.addEventListener('blur', commit);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); input.blur(); }
    if (e.key === 'Escape') { input.value = currentLabel || ''; input.blur(); }
  });
}

function promptNameNewSession() {
  if (!_panel) return;
  if (_panel.querySelector('.cp-name-modal-overlay')) return;
  const tab = activeTab();
  if (!tab) return;

  const projectOptions = (_projects || []).map(p => {
    const path = p?.path || p || '';
    const name = typeof path === 'string' ? (path.split(/[\\/]/).pop() || path) : '';
    return { path, name };
  }).filter(p => p.path);

  const overlay = document.createElement('div');
  overlay.className = 'cp-name-modal-overlay';
  overlay.innerHTML = `
    <div class="cp-name-modal" role="dialog" aria-modal="true">
      <div class="cp-name-modal-title">Name this session</div>
      <div class="cp-name-modal-row">
        <label class="cp-name-modal-label">Project</label>
        <select class="cp-name-modal-select" data-role="project">
          ${projectOptions.map(p => `<option value="${esc(p.path)}">${esc(p.name)}</option>`).join('')}
        </select>
      </div>
      <div class="cp-name-modal-row">
        <label class="cp-name-modal-label">Branch</label>
        <select class="cp-name-modal-select" data-role="branch" disabled>
          <option value="">(loading...)</option>
        </select>
      </div>
      <input type="text" class="cp-name-modal-input" placeholder="Session name..." maxlength="120" />
      <div class="cp-name-modal-actions">
        <button type="button" class="cp-name-modal-btn skip">Skip</button>
        <button type="button" class="cp-name-modal-btn save">Save</button>
      </div>
    </div>
  `;
  _panel.appendChild(overlay);

  const input = overlay.querySelector('.cp-name-modal-input');
  const saveBtn = overlay.querySelector('.cp-name-modal-btn.save');
  const skipBtn = overlay.querySelector('.cp-name-modal-btn.skip');
  const projectSel = overlay.querySelector('select[data-role="project"]');
  const branchSel = overlay.querySelector('select[data-role="branch"]');
  const labelEl = _panel.querySelector('.cp-session-label');

  const initialProject = tab.project || storage.getItem(STOR.project) || '';
  if (projectSel && initialProject) projectSel.value = initialProject;

  let branchOriginal = null;
  async function fetchBranchesForModal(path) {
    if (!path) return { branches: [], current: null };
    try {
      const res = await fetch(`/api/terminal/branches?path=${encodeURIComponent(path)}`);
      return await res.json();
    } catch { return { branches: [], current: null }; }
  }
  async function refreshBranches(path) {
    branchSel.disabled = true;
    branchSel.innerHTML = '<option value="">(loading...)</option>';
    const data = await fetchBranchesForModal(path);
    branchOriginal = data.current || null;
    const branches = data.branches || [];
    if (!branches.length) {
      branchSel.innerHTML = '<option value="">(none)</option>';
      branchSel.disabled = true;
    } else {
      fillSelectOptions(branchSel, branches.map(b => ({ value: b, label: b })));
      if (branchOriginal) branchSel.value = branchOriginal;
      branchSel.disabled = false;
    }
  }
  refreshBranches(projectSel?.value || initialProject);

  projectSel?.addEventListener('change', () => refreshBranches(projectSel.value));

  setTimeout(() => { input.focus(); input.select(); }, 10);

  let done = false;
  const close = () => { if (!done) { done = true; overlay.remove(); } };

  const commit = async (cancel) => {
    if (done) return;
    const val = input.value.trim();
    const chosenProject = projectSel?.value || '';
    const chosenBranch = branchSel?.value || '';
    close();
    if (cancel) return;

    const t = activeTab();

    if (t && chosenProject && chosenProject !== (t.project || '')) {
      t.project = chosenProject;
      storage.setItem(STOR.project, chosenProject);
      saveTabs();
      const $project = _panel?.querySelector('#cp-project');
      if ($project) {
        const items = (_projects || []).map(p => ({ value: p.path || p, label: (p.label || (p.path || p).split(/[\\/]/).pop()) }));
        ddPopulate($project, items, chosenProject);
      }
      loadBranches(chosenProject);
    }

    if (chosenProject && chosenBranch && branchOriginal && chosenBranch !== branchOriginal) {
      try {
        await fetch('/api/terminal/checkout', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ path: chosenProject, branch: chosenBranch }),
        });
        loadBranches(chosenProject);
      } catch (err) {
        console.error('[claude-panel] checkout failed:', err);
      }
    }

    if (!val) return;
    const sid = t?.sessionId;
    markClaudeSessionTitleManual(t);
    if (sid && !keepsNothing(t)) { storage.setItem(LABEL_PREFIX + sid, val); if (sessionActionsAvailable(t)) writeSessionTitle(sid, val, t?.project); }
    else if (t && !keepsNothing(t)) t.pendingLabel = val;
    if (labelEl) labelEl.textContent = val;
    if (t) { t.label = val; updatePillLabel(t); saveTabs(); }
  };

  saveBtn.addEventListener('click', () => commit(false));
  skipBtn.addEventListener('click', () => commit(true));
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); commit(false); }
    if (e.key === 'Escape') { e.preventDefault(); commit(true); }
  });
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) commit(true);
  });
}

// ── Session HTML snapshot helpers ──
function _normalizeSnapshotEntry(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const html = typeof entry.html === 'string' ? entry.html : '';
  if (!html) return null;
  return {
    v: Number(entry.v) || 1,
    html,
    updatedAt: Number(entry.updatedAt) || 0,
    label: typeof entry.label === 'string' ? entry.label : '',
    usage: (entry.usage && typeof entry.usage === 'object') ? entry.usage : null,
    todos: Array.isArray(entry.todos) ? entry.todos : null,
    // Before v3 the window was read off the first result.modelUsage key — often a
    // subagent's Haiku (200K) — so older snapshots fall back to the selected model's.
    contextWindow: Number(entry.v) >= 3 ? Number(entry.contextWindow) || 0 : 0,
    turns: Number(entry.turns) || 0,
    sessionCost: Number(entry.sessionCost) || 0,
    itemCount: Number(entry.itemCount) || 0,
    // 1: rebuilt from a history route that returns tool results (cp-tool-results.js).
    results: entry.results ? 1 : 0,
  };
}

function _persistSessionSnapshots(changedSid) {
  try {
    const source = (_sessionSnapshots && typeof _sessionSnapshots === 'object' && !Array.isArray(_sessionSnapshots))
      ? _sessionSnapshots : {};
    const entries = Object.entries(source)
      .map(([sid, e]) => [sid, _normalizeSnapshotEntry(e)])
      .filter(([, e]) => !!e)
      .sort(([, a], [, b]) => (b.updatedAt || 0) - (a.updatedAt || 0));
    const next = {};
    let totalChars = 0;
    for (const [sid, entry] of entries) {
      const size = entry.html.length;
      if (Object.keys(next).length >= MAX_SESSION_SNAPSHOTS) break;
      if (totalChars + size > MAX_SESSION_SNAPSHOT_CHARS && Object.keys(next).length) continue;
      totalChars += size;
      next[sid] = entry;
    }
    // Locally-evicted entries also leave the server store.
    for (const sid of Object.keys(source)) {
      if (!next[sid]) deleteBlob('claude-snapshots', sid);
    }
    _sessionSnapshots = next;
    // Upload ONLY the changed session's entry — the server enforces the same
    // caps via the prune query params.
    if (changedSid && next[changedSid]) {
      putBlob('claude-snapshots', changedSid, next[changedSid], {
        maxEntries: MAX_SESSION_SNAPSHOTS,
        maxChars: MAX_SESSION_SNAPSHOT_CHARS,
      });
    }
  } catch {}
}

function getSessionSnapshot(sid) {
  if (!sid) return null;
  return _normalizeSnapshotEntry(_sessionSnapshots?.[sid]);
}

function writeSessionSnapshot(tab) {
  if (tab?._agentScope) tab = tab._rootTab || Object.getPrototypeOf(tab);
  // A temporary chat's transcript is never stored.
  if (keepsNothing(tab)) return;
  const sid = tab?.sessionId || null;
  const $msgs = tab?.messagesEl || null;
  if (!sid || !$msgs) return;
  // Not loaded yet (a restored tab not shown so far), or half rebuilt: what is on screen is not the transcript.
  if (tab._historyDeferred || tab._historyRendering || tab._historyHold) return;
  const html = providerAuthSnapshot($msgs);
  if (!html.trim()) return;
  // Skip snapshot if the transcript only contains the empty-state placeholder
  if ($msgs.children.length === 1 && $msgs.firstElementChild?.classList?.contains('cp-empty')) return;
  if (!_sessionSnapshots || typeof _sessionSnapshots !== 'object' || Array.isArray(_sessionSnapshots)) {
    _sessionSnapshots = {};
  }
  const itemCount = [...$msgs.children].filter(n =>
    !n.classList?.contains('cp-empty') && !n.classList?.contains('thinking')
  ).length;
  _sessionSnapshots[sid] = {
    v: 3,
    html,
    updatedAt: Date.now(),
    label: tab.label || '',
    usage: tab.usage ? { ...tab.usage } : null,
    todos: Array.isArray(tab.todos) && tab.todos.length ? tab.todos.map(t => ({ ...t })) : null,
    contextWindow: tab.contextWindow || 0,
    turns: tab.turns || 0,
    sessionCost: tab.sessionCost || 0,
    itemCount,
    results: tab._historyResults || _sessionSnapshots[sid]?.results ? 1 : 0,
  };
  _persistSessionSnapshots(sid);
  // What is stored now is what the tab shows (_snapshotBehind).
  _snapshotFlag(tab)?.clear();
  tab._snapshotMetaKey = _snapshotMetaKey(tab);
}

// ── Is the stored snapshot behind the tab? ──
// The transcript is watched for any change (dom-change-flag.js); the fields stored next to it are compared.
function _snapshotFlag(tab) {
  const el = tab?.messagesEl;
  if (!el) return null;
  if (tab._snapshotFlagEl !== el) {
    tab._snapshotFlag?.disconnect();
    // The far-row declarations (transcript-rows.js) are not part of what is stored: scrolling is no change.
    tab._snapshotFlag = createDomChangeFlag(el, { ignore: (record) => isFarRowStyleRecord(record, el) });
    tab._snapshotFlagEl = el;
  }
  return tab._snapshotFlag;
}

function _snapshotMetaKey(tab) {
  return JSON.stringify([
    tab.sessionId || '', tab.label || '', tab.usage || null,
    Array.isArray(tab.todos) && tab.todos.length ? tab.todos : null,
    tab.contextWindow || 0, tab.turns || 0, tab.sessionCost || 0, tab._historyResults ? 1 : 0,
  ]);
}

function _snapshotBehind(tab) {
  if (tab?._agentScope) tab = tab._rootTab || Object.getPrototypeOf(tab);
  if (!tab) return false;
  if (tab._snapshotDirty) return true;
  const flag = _snapshotFlag(tab);
  return !flag || flag.changed() || tab._snapshotMetaKey !== _snapshotMetaKey(tab);
}

// ── Snapshot scheduling — boundary writes, not per-append ──
// Serializing a transcript's innerHTML on a 350ms debounce during streaming
// was the single largest source of streaming-time work (and upload churn).
// Appends now only mark the tab dirty; real writes happen at hard boundaries
// (turn end, tab switch, close, pagehide/hidden) plus a 30s safety write for
// very long turns. Crash recovery is still backed by the server JSONL rebuild.
let _snapshotFlushTimer = null;
const SNAPSHOT_IDLE_MS = 5_000;        // flush idle (non-running) dirty tabs after 5s
const SNAPSHOT_MAX_STALE_MS = 30_000;  // running tabs: at most one write per 30s

function _armSnapshotFlusher() {
  if (_snapshotFlushTimer) return;
  _snapshotFlushTimer = setTimeout(() => {
    _snapshotFlushTimer = null;
    _flushDirtySnapshots();
  }, SNAPSHOT_IDLE_MS);
}

function _flushDirtySnapshots() {
  let remaining = false;
  for (const tab of _tabs) {
    if (!tab._snapshotDirty) continue;
    const stale = Date.now() - (tab._snapshotLastWrite || 0) > SNAPSHOT_MAX_STALE_MS;
    if (!tab.running || stale) {
      tab._snapshotDirty = false;
      tab._snapshotLastWrite = Date.now();
      if (typeof requestIdleCallback === 'function') {
        requestIdleCallback(() => writeSessionSnapshot(tab), { timeout: 2000 });
      } else {
        writeSessionSnapshot(tab);
      }
    } else {
      remaining = true; // running and recently written — re-check later
    }
  }
  if (remaining) _armSnapshotFlusher();
}

function scheduleSessionSnapshotSave(tab) {
  // Agent scopes inherit sessionId but own a tiny nested-feed messagesEl —
  // snapshotting one would overwrite the real transcript. Resolve the root.
  if (tab?._agentScope) tab = tab._rootTab || Object.getPrototypeOf(tab);
  if (!tab?.sessionId || !tab?.messagesEl || keepsNothing(tab)) return;
  tab._snapshotDirty = true;
  _armSnapshotFlusher();
}

function flushSessionSnapshotSave(tab) {
  if (!tab) return;
  if (tab._snapshotTimer) { clearTimeout(tab._snapshotTimer); tab._snapshotTimer = null; } // legacy field
  tab._snapshotDirty = false;
  tab._snapshotLastWrite = Date.now();
  writeSessionSnapshot(tab);
}

function flushAllSessionSnapshots() {
  for (const tab of _tabs) flushSessionSnapshotSave(tab);
}

function renderStoredSession(snapshot, $msgs, tab) {
  const norm = _normalizeSnapshotEntry(snapshot);
  if (!norm || !$msgs) return false;
  // A snapshot comes back from storage and may predate the sanitiser: it is rebuilt
  // from the stored-transcript allowlist every panel uses (asst-sanitize.js).
  $msgs.replaceChildren(sanitizeStoredHtml(norm.html));
  // Restored DOM has no event handlers. Pending prompts (permission, plan, ask
  // cards) are stale and go, answered ones stay inert; the read-only actions
  // are wired again from what the markup saved: rewind (prompt uuid), the
  // header toggle of Bash / diff / agent cards, "Show all" on a clipped result,
  // a past subagent's transcript, "Load earlier". See cp/cp-rehydrate.js.
  rehydrateStoredTranscript($msgs, {
    attachRewind: (row, uuid) => _attachRewindButton(tab, row, uuid),
    wireSubagent: (card, agentId) => _wireSubagentTranscript(tab, card, agentId),
    loadFullResult: (toolUseId) => _fetchToolResultText(tab, toolUseId),
    // The stored note gives way to a live one for the same page.
    restorePager: (note, state) => {
      const sid = $msgs._historySid || tab?.sessionId;
      if (!sid || !tab || tab.messagesEl !== $msgs) throw new Error('no tab to load into');
      note.remove();
      _addHistoryPager(tab, $msgs, sid, _historyProject(tab) || undefined, { total: state.total, start: state.start, messages: { length: state.total - state.start } });
    },
  });
  // Copy buttons (an older snapshot's are replaced) + file path links
  addCopyButtons($msgs);
  linkifyFilePaths($msgs);
  if (tab) {
    if (norm.usage) {
      tab.usage.inputTokens = norm.usage.inputTokens || 0;
      tab.usage.outputTokens = norm.usage.outputTokens || 0;
      tab.usage.cacheRead = norm.usage.cacheRead || 0;
      tab.usage.cacheWrite = norm.usage.cacheWrite || 0;
    }
    if (norm.contextWindow) tab.contextWindow = norm.contextWindow;
    if (norm.turns) tab.turns = norm.turns;
    if (norm.sessionCost) tab.sessionCost = norm.sessionCost;
    if (norm.todos?.length) {
      tab.todos = norm.todos.map(t => ({ ...t }));
      // Only the active tab renders the dock — switchTab re-renders for the rest
      if (tab === activeTab()) { try { renderTodoWidget(tab); } catch {} }
    }
    renderGauge(tab);
  }
  return true;
}

// One row of GET /api/claude-code/sessions/:id/messages into the transcript.
// Same cards as the live path: buildTool for calls, updateToolResult (with the
// typed output) for results, so a reopened session looks like it did live.
function _renderHistoryRow(tab, $msgs, m) {
  const live = !!tab && tab.messagesEl === $msgs; // the live renderers resolve cards through the tab
  if (m.role === 'user') {
    const el = document.createElement('div'); el.className = 'msg msg-user';
    const bubble = document.createElement('div'); bubble.className = 'msg-bubble'; bubble.textContent = m.text;
    el.appendChild(bubble); $msgs.appendChild(el);
    // A slash or shell command the user ran, or a prompt queued while Claude worked.
    if (m.command) el.classList.add('cp-msg-command');
    if (m.queued) bubble.title = 'Sent while Claude was working';
    // The prompt's uuid: what rewind and "edit and retry" address. (A local
    // command has no checkpoint and is not a point to rewind to.)
    if (m.uuid && !m.command) { if (live) _stampUserMessageUuid(tab, m.uuid); else el.dataset.uuid = m.uuid; }
    return;
  }
  if (m.role === 'assistant') {
    // Only calls, right after an assistant row (its words, or the calls before them): the same
    // row, as the live path shows a run of calls (toolRunRow).
    const onlyCalls = !m.text && !m.thinking && Array.isArray(m.tools) && m.tools.length > 0
      && m.tools.every(t => t && typeof t === 'object' && t.name && t.name !== 'AskUserQuestion' && t.name !== 'ExitPlanMode');
    const runRow = onlyCalls ? toolRunRowIn($msgs, live ? tab.thinkingEl : null, { afterWords: true }) : null;
    if (runRow) {
      const runWrap = runRow.querySelector(':scope > .msg-content');
      for (const t of m.tools) {
        const card = buildTool(t, tab);
        if (!card) continue;
        if (t.id && $msgs._replayCards instanceof Map) $msgs._replayCards.set(String(t.id), card);
        runWrap.appendChild(card);
      }
      if (m.uuid) runRow.dataset.uuids = [runRow.dataset.uuids, m.uuid].filter(Boolean).join(' ');
      if (live && tab._pendingResults instanceof Map && tab._pendingResults.size) {
        for (const t of m.tools) {
          const ev = t?.id ? takePendingResult(tab, t.id) : null;
          if (ev) { try { updateToolResult(tab, ev); } catch {} }
        }
      }
      return;
    }
    const el = document.createElement('div'); el.className = 'msg msg-assistant';
    if (m.uuid) el.dataset.uuids = m.uuid;
    const avatar = document.createElement('div'); avatar.className = 'msg-avatar';
    avatar.innerHTML = CLAUDE_ICON; el.appendChild(avatar);
    const wrap = document.createElement('div'); wrap.className = 'msg-content';
    if (m.thinking) {
      const thinkEl = document.createElement('details');
      thinkEl.className = 'msg-thinking';
      thinkEl.innerHTML = `<summary><span class="msg-thinking-icon">${THINKING_ICON}</span><span class="msg-thinking-label">Thinking</span><span class="msg-thinking-chevron">&#x203A;</span></summary><div class="msg-thinking-content"></div>`;
      thinkEl.querySelector('.msg-thinking-content').textContent = m.thinking;
      wrap.appendChild(thinkEl);
    }
    if (m.text) {
      const body = document.createElement('div'); body.className = 'msg-body';
      body._rawMd = m.text;
      body.innerHTML = md(m.text);
      linkifyFilePaths(body);
      addCopyButtons(body);
      wrap.appendChild(body);
    }
    for (const t of m.tools || []) {
      if (typeof t === 'object' && t.name) {
        // A question or a plan that was already answered: a record of it, not
        // the interactive card (and not a JSON dump).
        let card;
        if (t.name === 'AskUserQuestion') card = buildHistoryAskCard(t);
        else if (t.name === 'ExitPlanMode') card = buildHistoryPlanCard(t);
        else card = buildTool(t, tab);
        if (card) {
          if (t.id && $msgs._replayCards instanceof Map) $msgs._replayCards.set(String(t.id), card);
          wrap.appendChild(card);
        }
      } else {
        // Legacy: tool name string only
        const tName = String(t);
        const summary = document.createElement('div'); summary.className = 'msg-tools-summary';
        if (isSynaBunTool(tName)) {
          const sMeta = getSynaBunMeta(tName);
          summary.textContent = sMeta?.label || synaBunToolKey(tName);
          summary.classList.add('synabun-summary');
        } else {
          summary.textContent = tName;
        }
        wrap.appendChild(summary);
      }
    }
    el.appendChild(wrap); $msgs.appendChild(el);
    // Live results that arrived for these cards while the replay had not built them.
    if (live && tab._pendingResults instanceof Map && tab._pendingResults.size) {
      for (const t of m.tools || []) {
        const ev = t?.id ? takePendingResult(tab, t.id) : null;
        if (ev) { try { updateToolResult(tab, ev); } catch {} }
      }
    }
    return;
  }
  if (m.role === 'tool_result' && m.toolUseId) {
    if (fillHistoryCard($msgs, m)) return;
    const indexedCard = $msgs._replayCards instanceof Map ? $msgs._replayCards.get(String(m.toolUseId)) : null;
    if (live) {
      // Marked as a replayed result: it is not kept as pending, and its todos are already in the precomputed list.
      tab._replayRow = true;
      try { updateToolResult(tab, { type: 'tool_result', tool_use_id: m.toolUseId, content: m.text || '', is_error: !!m.isError, tool_use_result: m.structured }); }
      finally { tab._replayRow = false; }
      // A subagent of a past session: its own transcript loads when the card is opened.
      const agentId = m.structured?.agentId;
      const agentCard = agentId && sessionActionsAvailable(tab)
        ? ((indexedCard?.classList?.contains('cp-agent-card') ? indexedCard : null) || $msgs.querySelector(`.cp-agent-card[data-tool-id="${CSS.escape(m.toolUseId)}"]`))
        : null;
      if (agentCard) _wireSubagentTranscript(tab, agentCard, String(agentId));
      return;
    }
    // No tab behind this container: plain text into the card.
    const card = (indexedCard?.matches?.('.tool-card') ? indexedCard : null) || $msgs.querySelector(`.tool-card[data-tool-id="${CSS.escape(m.toolUseId)}"]`);
    const rLbl = card?.querySelector('.tool-result-label');
    const rSec = card?.querySelector('.tool-result-content');
    if (rSec && m.text) {
      rSec.textContent = m.text.slice(0, 2000);
      rLbl.hidden = false; rSec.hidden = false;
      card.classList.add(m.isError ? 'tool-error' : 'tool-ok');
    }
    return;
  }
  if (m.role === 'system' && m.subtype === 'compact_boundary') {
    renderCompactBoundary({ messagesEl: $msgs }, m);
    return;
  }
  // A background task's report, as the server read it: a card linked to its task.
  if (m.role === 'system' && m.subtype === 'origin' && Array.isArray(m.notifications) && m.notifications.length) {
    for (const card of historyNoticeCards(tab, m, t)) $msgs.appendChild(card);
    return;
  }
  // What started a turn nobody typed, a warning the CLI wrote, a command's output.
  const view = describeHistorySystemRow(m);
  if (!view) return;
  if (view.kind === 'output') {
    const el = document.createElement('div');
    el.className = `msg msg-info-card cp-info-${view.isError ? 'warn' : 'info'}`;
    const inner = document.createElement('div'); inner.className = 'cp-info-body';
    const title = document.createElement('div'); title.className = 'cp-info-title'; title.textContent = 'Command output';
    const content = document.createElement('div'); content.className = 'cp-info-content';
    content.innerHTML = md(view.text.replace(/\x1b\[[0-9;]*[A-Za-z]/g, ''));
    inner.append(title, content); el.appendChild(inner); $msgs.appendChild(el);
    return;
  }
  const el = document.createElement('div');
  el.className = view.kind === 'warn' ? 'msg-warn' : (view.kind === 'error' ? 'msg-error' : 'msg-status');
  el.textContent = view.text;
  $msgs.appendChild(el);
}

// A replayed agent card has no nested feed (subagent messages are stored in
// their own transcript). Opening the card fetches it, once.
function _wireSubagentTranscript(tab, card, agentId) {
  const hdr = card.querySelector('.tool-hdr');
  const feed = card.querySelector('.cp-agent-feed');
  // Wired once per element. (The agent id is also kept in the markup, so a card
  // restored from a snapshot can be wired again: it lost this listener.)
  if (!tab || !hdr || !feed || card._transcriptWired) return;
  card._transcriptWired = true;
  card.dataset.agentId = agentId;
  hdr.addEventListener('click', () => {
    if (card.dataset.transcript || !tab.sessionId || !sessionActionsAvailable(tab) || keepsNothing(tab)) return;
    card.dataset.transcript = 'loading';
    fetchSubagentMessages(tab.sessionId, agentId, tab.project).then((r) => {
      card.dataset.transcript = 'loaded';
      const box = document.createElement('div');
      box.className = 'cp-agent-transcript';
      for (const m of r.messages || []) { try { _renderHistoryRow(null, box, m); } catch {} }
      if (box.childElementCount) feed.insertBefore(box, feed.firstChild);
    }).catch(() => { card.dataset.transcript = ''; });
  });
}

// The full text of one tool result, read again from the transcript: a restored
// snapshot holds only the part of a long result that was on screen.
async function _fetchToolResultText(tab, toolUseId) {
  // (A temporary chat has no transcript to read it from.)
  if (!tab?.sessionId || !toolUseId || keepsNothing(tab)) return null;
  const params = new URLSearchParams({ tool: toolUseId });
  const project = _historyProject(tab);
  if (project) params.set('project', project);
  if (tab.accountId) params.set('account', tab.accountId);
  const res = await fetch(`/api/claude-code/sessions/${encodeURIComponent(tab.sessionId)}/messages?${params}`);
  const full = fullResultFromHistory(await res.json(), toolUseId);
  // A server that was not restarted cannot return one result: say that.
  if (full.notice) throw Object.assign(new Error(full.notice), { notice: full.notice });
  return full.text;
}

// "Showing the last N of M": with a server that pages (it sends `start`), the
// note carries a button that loads the page before it.
function _addHistoryPager(tab, $msgs, sid, project, data) {
  if (!(data.total > data.messages.length)) return;
  const note = document.createElement('div'); note.className = 'msg-status cp-history-pager';
  const label = document.createElement('span');
  const start = Number.isFinite(data.start) ? data.start : null;
  label.textContent = start === null
    ? `Showing last ${data.messages.length} of ${data.total} messages`
    : `Showing ${data.total - start} of ${data.total} entries`;
  note.appendChild(label);
  // Where this page starts: a snapshot restore builds a live pager from it
  // (cp/cp-rehydrate.js), a stored button being markup without a listener.
  if (start !== null) { note.dataset.start = String(start); note.dataset.total = String(data.total); }
  $msgs.prepend(note);
  if (start === null || start <= 0 || !tab || tab.messagesEl !== $msgs) return;
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'cp-engine-retry';
  btn.textContent = 'Load earlier';
  note.append(' ', btn);
  btn.addEventListener('click', async () => {
    if (tab.running) { appendStatus(tab, 'Earlier messages can be loaded once Claude is idle.'); return; }
    btn.disabled = true;
    try {
      const params = new URLSearchParams({ limit: '500', before: String(start) });
      if (project) params.set('project', project);
      if (tab.accountId) params.set('account', tab.accountId);
      const page = await fetch(`/api/claude-code/sessions/${encodeURIComponent(sid)}/messages?${params}`).then(r => r.json());
      if (!page.messages?.length || tab.closed) { note.remove(); return; }
      // Render at the end (the live renderers append), then move the block up.
      const tail = $msgs.lastElementChild;
      tab._replaying = (tab._replaying || 0) + 1;
      const replayCards = new Map();
      $msgs._replayCards = replayCards;
      try { for (const m of page.messages) _renderHistoryRow(tab, $msgs, m); }
      finally {
        if ($msgs._replayCards === replayCards) delete $msgs._replayCards;
        tab._replaying = Math.max(0, (tab._replaying || 1) - 1);
      }
      const added = [];
      for (let n = tail?.nextElementSibling; n; n = n.nextElementSibling) added.push(n);
      markHistoryRows(added, 'earlier'); // history: a later rebuild replaces it
      const anchor = note.nextElementSibling;
      for (const n of added) $msgs.insertBefore(n, anchor);
      try { collapseAdjacentMcpTools($msgs); } catch {}
      try { settleReplayedCards($msgs, tab); } catch {}
      // What the user asked to see must survive the next prune.
      $msgs._pruneCap = $msgs.childElementCount + MAX_MSG_CHILDREN;
      note.remove();
      _addHistoryPager(tab, $msgs, sid, project, { total: page.total, start: page.start, messages: { length: page.total - page.start } });
    } catch {
      btn.disabled = false;
      label.textContent = 'Could not load earlier messages';
    }
  });
}

// The project a tab's history is read from: its own (the picker shows the
// active tab's, so it stands in only for that one). cp/cp-restore.js.
function _historyProject(tab) {
  return historyProjectOf(tab, { pickerProject: ddGetValue(_panel?.querySelector('#cp-project')), isActive: !tab || tab === activeTab() });
}

// The registered project a session's transcript is under, when it is not the
// one the tab names: read from the session's own entry in the session list
// (the list finds a session by its id). '' when the list does not know it.
// `account`: the tab's Claude account. A named account keeps its transcripts
// in its own config directory, so the list is asked for that catalogue.
async function _transcriptOwner(sid, project, account) {
  try { return transcriptOwner(await fetchClaudeSessions({ search: sid, limit: 5, account: account || '' }), sid, project || ''); } catch { return ''; }
}

// Forget a session's stored snapshot (its transcript no longer says what it shows).
function _dropSessionSnapshot(sid) {
  try { delete _sessionSnapshots[sid]; deleteBlob('claude-snapshots', sid); } catch {}
}

// Loads of one container run one at a time, the newest asked for wins (queueHistoryLoad, cp/cp-restore.js).
// The tab that owns the container is taken once, here: per-tab state (todos, usage, the snapshot) never goes
// to another tab, and a tab closed meanwhile stops the load. While any load of a tab runs, its live
// transcript messages wait in its buffer (historyGate in handleTabMsg) and play after the history.
function loadSessionHistory(sid, $msgs) {
  if (!$msgs) $msgs = activeTab()?.messagesEl;
  if (!$msgs) return Promise.resolve();
  const ownerTab = _tabs.find(t => t.messagesEl === $msgs) || null;
  if (ownerTab && ownerTab._historyDeferred === sid) ownerTab._historyDeferred = false;
  if (ownerTab) ownerTab._historyHold = (ownerTab._historyHold || 0) + 1;
  const job = queueHistoryLoad($msgs, (isStale, ticket) => {
    const stale = () => isStale() || !!(ownerTab && (ownerTab.closed || ownerTab.messagesEl !== $msgs));
    if (stale()) return;
    return _loadSessionHistoryNow(sid, $msgs, ownerTab, stale, ticket);
  });
  return job.finally(() => {
    if (!ownerTab) return;
    ownerTab._historyHold = Math.max(0, (ownerTab._historyHold || 1) - 1);
    if (!ownerTab._historyHold && ownerTab._msgBuffer?.length && !ownerTab.closed) _flushMsgBuffer(ownerTab);
    // The transcript was drawn again: the end card of a dispatched worker (the last row) goes back under it.
    if (!ownerTab._historyHold) placeWorkerEnd(ownerTab);
  });
}

async function _loadSessionHistoryNow(sid, $msgs, ownerTab, stale, ticket) {
  // Try local snapshot first — exact replay of the live render, lossless.
  // Snapshot hydration is async (blob store); wait for it so a fresh page
  // load doesn't miss its own snapshots and rebuild from JSONL needlessly.
  try { await _snapshotsReady; } catch {}
  if (stale()) return;
  const snap = getSessionSnapshot(sid);
  let restored = null; // the rows the snapshot put back, when a rebuild follows it
  if (snap && snap.html) {
    const tab = ownerTab;
    $msgs._historySid = sid; // the session this transcript shows (a restored pager loads its earlier pages)
    if (renderStoredSession(snap, $msgs, tab)) {
      restored = [...$msgs.children];
      markHistoryRows(restored, ticket); // the next rebuild replaces them
      scrollEnd();
      // Background refresh: pull latest JSONL in case the session continued in
      // another window, or was rewound there. The probe reads what the owning
      // tab reads (its project, its Claude account). The snapshot stays only
      // when the transcript still ends where the snapshot does: more rows,
      // another branch (even a shorter one), an account that is gone or tool
      // results the server can now return fall through to the rebuild below
      // (snapshotVerdict, cp/cp-restore.js).
      try {
        const project = _historyProject(tab);
        const params = new URLSearchParams({ limit: '1' });
        if (project) params.set('project', project);
        if (tab?.accountId) params.set('account', tab.accountId);
        const probe = await fetch(`/api/claude-code/sessions/${encodeURIComponent(sid)}/messages?${params}`);
        const probeData = await probe.json();
        if (stale()) return;
        // `visible` counts prompts and replies only (a server that predates it sends `total`).
        if ((probeData?.visible ?? probeData?.total ?? 0) > (snap.itemCount || 0) + 2) {
          // Upstream has materially more content — fall through to full rebuild
        } else if (snapshotWantsResults(snap, probeData)) {
          // Stored while the server could not return tool results; it can now.
        } else if (snapshotVerdict(snap, probeData, shownUuids($msgs), { tail: shownTail($msgs) }) === 'rebuild') {
          // The transcript does not end where the snapshot does: another branch
          // is active, it was cut back to an entry shown further up, it is
          // empty, it is not in the tab's project, or the tab's account is gone.
        } else {
          return;
        }
      } catch { return; }
    }
  }
  const accountTab = ownerTab;
  let project = _historyProject(ownerTab || activeTab()) || undefined;
  const readHistory = async (from) => {
    const params = new URLSearchParams({ limit: '500' });
    if (from) params.set('project', from);
    // A tab under another Claude account reads that account's transcripts.
    if (accountTab?.accountId) params.set('account', accountTab.accountId);
    const res = await fetch(`/api/claude-code/sessions/${encodeURIComponent(sid)}/messages?${params}`);
    return res.json();
  };
  try {
    let data = await readHistory(project);
    if (stale()) return;
    // The tab's Claude account was removed in Settings: say so. Its transcripts
    // are not looked for under the default account (another identity's folder).
    if (data.code === 'account_unavailable') {
      const note = document.createElement('div');
      note.className = 'msg-error';
      note.textContent = `${data.error || 'The Claude account of this tab is no longer set up in SynaBun.'} Its history cannot be shown; pick another account with /account to start a new chat.`;
      $msgs.replaceChildren(note);
      return;
    }
    // The transcript is not in the project the tab names. The server looks
    // nowhere else for a named project; the session's own entry in the
    // session list says which registered project it is under, and it is read
    // from there (and remembered for this session, so the tab asks there next time).
    if (historyOutcome(data) === 'not_in_project') {
      const owner = await _transcriptOwner(sid, project, accountTab?.accountId || '');
      const moved = owner ? await readHistory(owner) : null;
      if (stale()) return;
      if (moved && historyOutcome(moved) !== 'not_in_project' && historyOutcome(moved) !== 'not_found' && historyOutcome(moved) !== 'refused') {
        data = moved;
        project = owner;
        if (accountTab && accountTab.sessionId === sid) { accountTab.transcriptAt = { sessionId: sid, project: owner }; saveTabs(); }
      }
    }
    // Not found is said as such: the session is not empty, its transcript is
    // somewhere this tab does not look, or gone.
    if (historyOutcome(data) === 'not_in_project' || historyOutcome(data) === 'not_found') {
      const missing = document.createElement('div');
      missing.className = 'msg-status cp-history-missing';
      missing.textContent = historyNotFoundText(data, { project });
      $msgs.replaceChildren(missing);
      return;
    }
    // The route refused (the tab's project is not a registered one): that is
    // said, not shown as an empty session.
    if (data.error && !data.messages?.length) {
      const refused = document.createElement('div');
      refused.className = 'msg-status';
      refused.textContent = `This session's history could not be read: ${data.error}`;
      $msgs.replaceChildren(refused);
      return;
    }
    if (historyOutcome(data) === 'empty') {
      // An empty transcript: what a snapshot still shows of it is stale.
      if (restored) _dropSessionSnapshot(sid);
      $msgs.innerHTML = '<div class="msg-status">No messages in this session</div>';
      return;
    }
    // Chunked rebuild: rendering 500 messages in one task froze the UI during
    // cold restore / orphan resync. A newer load of this container (reattach resync,
    // in-tab session switch) or the tab closing stops this one at its next yield.
    // What an earlier rebuild of this container left (finished, stopped half way, or
    // the snapshot put back above) is taken out: never a second copy after it.
    for (const node of earlierHistoryRows($msgs.children, ticket)) node.remove();
    if (restored) for (const node of restored) node.remove();
    // Rows that came live before the load (the history goes before them: it is older).
    const live = liveRows($msgs.children);
    const liveAnchor = live[0] || null;
    const liveSet = new Set(live);
    // Newest rows first, whether a stored snapshot was on screen or not: the end of the conversation is
    // drawn in this task and the earlier rows go in above it, a chunk per task. A snapshot that turned out
    // to be behind used to be taken out and the whole session drawn again from its first message down, so
    // the panel showed the oldest rows and reached the newest last, a dozen tasks later.
    const { head, tail } = splitHistoryTail(data.messages, 40);
    // Renders rows at the end, marks them as this load's, and moves them before `before`.
    const renderRows = (rows, before) => renderHistoryRowsInto($msgs, rows, (m) => _renderHistoryRow(ownerTab, $msgs, m), { before, ticket, skip: liveSet });
    // Replay goes through the live renderers (tool cards, typed results), marked
    // so it leaves no activity behind: no hook-strip entries, no statusline verb.
    if (ownerTab) ownerTab._replaying = (ownerTab._replaying || 0) + 1;
    if (ownerTab) ownerTab._historyRendering = (ownerTab._historyRendering || 0) + 1;
    if (ownerTab && head.length) {
      const precomputedTodos = replayTodosFromMessages(data.messages, ownerTab.todos);
      if (precomputedTodos) ownerTab.todos = precomputedTodos;
      ownerTab._skipReplayTodos = true;
    }
    const replayCards = new Map();
    $msgs._replayCards = replayCards;
    try {
      if (head.length) {
        const tailNodes = renderRows(tail, liveAnchor);
        const firstTailNode = tailNodes[0] || liveAnchor;
        scrollEnd();
        const CHUNK = 50;
        for (let offset = 0; offset < head.length; offset += CHUNK) {
          await new Promise(r => setTimeout(r, 0));
          if (stale()) return;
          renderRows(head.slice(offset, offset + CHUNK), firstTailNode);
          // Following the bottom: stay there. Scrolled up: the browser's scroll anchoring keeps the rows in view.
          if (ownerTab === activeTab()) scrollEnd();
        }
      } else {
        const CHUNK = 40;
        for (let offset = 0; offset < data.messages.length; offset += CHUNK) {
          if (offset) {
            await new Promise(r => setTimeout(r, 0));
            if (stale()) return;
          }
          renderRows(data.messages.slice(offset, offset + CHUNK), liveAnchor);
        }
      }
    } finally {
      if ($msgs._replayCards === replayCards) delete $msgs._replayCards;
      if (ownerTab) {
        delete ownerTab._skipReplayTodos;
        ownerTab._historyRendering = Math.max(0, (ownerTab._historyRendering || 1) - 1);
        ownerTab._replaying = Math.max(0, (ownerTab._replaying || 1) - 1);
        // Live results kept for cards this page never built (cut by the page) are dropped.
        if (!ownerTab._historyRendering) ownerTab._pendingResults = null;
      }
    }
    try { collapseAdjacentMcpTools($msgs); } catch {}
    // Always for the tab on screen: a list the page emptied must clear the dock too.
    if (ownerTab && ownerTab === activeTab()) { try { renderTodoWidget(ownerTab); } catch {} }
    // Calls whose result is not in this page (interrupted, or cut by the page) stop looking busy.
    try { settleReplayedCards($msgs, ownerTab); } catch {}
    pruneMessages($msgs);
    _addHistoryPager(ownerTab, $msgs, sid, project, data);
    // A server that was not restarted returns the calls without their results:
    // one quiet line instead of silently empty cards. The snapshot stored below
    // carries it, and is rebuilt once the server can return them.
    const noResults = historyResultsNotice(data);
    if (noResults) {
      const note = document.createElement('div');
      note.className = `msg-status ${HISTORY_NO_RESULTS_CLASS}`;
      note.textContent = noResults;
      $msgs.appendChild(note);
    }
    if (ownerTab) ownerTab._historyResults = historyHasResultSupport(data);
    // The pager and the notes are this load's too (a later rebuild replaces them).
    markHistoryRows([...$msgs.children].filter(n => !liveSet.has(n) && n[HISTORY_ROW_KEY] == null), ticket);
    // Populate context gauge from session history usage
    const tab = ownerTab;
    if (tab && data.usage) {
      tab.usage.inputTokens = data.usage.input_tokens || 0;
      tab.usage.outputTokens = data.usage.output_tokens || 0;
      tab.usage.cacheRead = data.usage.cache_read_input_tokens || 0;
      tab.usage.cacheWrite = data.usage.cache_creation_input_tokens || 0;
      if (data.contextWindow) tab.contextWindow = data.contextWindow;
      tab.turns = data.turns || 0;
      renderGauge(tab);
    }
    scrollEnd();
    // Cache the rebuilt transcript (debounced so DOM serialization never blocks session open).
    if (tab && tab.sessionId === sid) scheduleSessionSnapshotSave(tab);
  } catch {
    if (stale()) return;
    $msgs.innerHTML = '<div class="msg-status">Failed to load history</div>';
  }
}

// ── Copy buttons on pre blocks ──
// The shared Copy button (code-copy.js, ui-code-copy.js) on every block under `el`
// that has none: a tool result, a block of a restored snapshot. A Markdown block
// already has it (renderMarkdown writes it in, also while a reply streams). One
// listener per document (installCodeCopy) takes every click, so a button put back
// from a snapshot works as it is.
function addCopyButtons(el) {
  decorateCodeBlocks(el);
  // An answer put back from a snapshot saved before the reading layer gets its tables framed (ui-output.js).
  // Markdown bodies only; a diff's lines are coloured just below.
  (el.matches?.('.msg-body') ? [el] : el.querySelectorAll?.('.msg-body') || []).forEach((body) => decorateOutput(body, { diff: false }));
  el.querySelectorAll('pre').forEach(pre => {
    // Colorize diff lines inline when the code block is a diff
    const code = pre.querySelector('code');
    if (code && /\bdiff\b/i.test(code.className) && !code.dataset.diffWrapped) {
      const raw = code.textContent || '';
      const lines = raw.split(/\r?\n/);
      const html = lines.map(line => {
        const c = line[0] || '';
        let cls = '';
        if (c === '+' && line[1] !== '+') cls = 'cp-diff-add';
        else if (c === '-' && line[1] !== '-') cls = 'cp-diff-del';
        else if (/^@@/.test(line)) cls = 'cp-diff-hunk';
        else if (/^(\+\+\+|---)/.test(line)) cls = 'cp-diff-file';
        return cls ? `<span class="${cls}">${esc(line)}</span>` : esc(line);
      }).join('\n');
      code.innerHTML = html;
      code.dataset.diffWrapped = '1';
    }
  });
}

// ── File path linking ──
function linkifyFilePaths(el) {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  const pathRe = /(?:(?:[A-Za-z]:)?(?:[/\\][\w.@\-]+){2,}(?::(\d+))?)(?=\s|$|[)"',;])/g;
  for (const node of nodes) {
    if (node.parentElement?.closest('pre, code, a')) continue;
    const text = node.textContent;
    pathRe.lastIndex = 0;
    if (!pathRe.test(text)) continue;
    pathRe.lastIndex = 0;
    const frag = document.createDocumentFragment();
    let last = 0, match;
    while ((match = pathRe.exec(text))) {
      if (match.index > last) frag.appendChild(document.createTextNode(text.slice(last, match.index)));
      const a = document.createElement('a');
      a.className = 'file-link';
      a.href = '#';
      a.textContent = match[0];
      a.title = 'Click to copy path';
      // Click handled by _onMessagesClick (delegation)
      frag.appendChild(a);
      last = match.index + match[0].length;
    }
    if (last < text.length) frag.appendChild(document.createTextNode(text.slice(last)));
    if (last > 0) node.parentNode.replaceChild(frag, node);
  }
}

// ── Cost loading ──
async function loadMonthlyCost() {
  try {
    const res = await fetch('/api/claude-skin/cost').then(r => r.json());
    if (res.month) {
      _totalCost = res.month.totalUsd || 0;
    }
  } catch {}
  _updateCostLabel();
}

async function syncSessionCosts() {
  for (const tab of _tabs) {
    if (!tab.sessionId || keepsNothing(tab)) continue;
    try {
      const res = await fetch(`/api/claude-skin/cost/session/${tab.sessionId}`);
      if (!res.ok) continue;
      const data = await res.json();
      if (typeof data.cost === 'number' && data.cost > 0) {
        tab.sessionCost = data.cost;
      }
    } catch {}
  }
  _updateCostLabel();
  saveTabs();
}

function _updateCostLabel() {
  const $cost = _panel?.querySelector('#cp-cost');
  if (!$cost) return;
  const sc = activeTab()?.sessionCost || 0;
  $cost.textContent = `$${sc.toFixed(2)}`;
  const monthLabel = new Date().toLocaleString('en', { month: 'short' });
  $cost.title = `Session cost · ${monthLabel} total: $${_totalCost.toFixed(2)}`;
  // Sync navbar cost label directly
  const navLabel = document.querySelector('#titlebar-cost-btn .bar-cost-label');
  if (navLabel) navLabel.textContent = '$' + sc.toFixed(2);
}

// ── Context settings (header cog + popover, cp/cp-context-menu.js) ──

// Whether the active tab shows as compacting. The Compact button is in the
// popover, which exists only while it is open: the state is kept here and every
// render of the popover reads it, so a call made while it is closed is not lost.
let _compactingUI = false;
function _setCompactingUI(on) {
  _compactingUI = !!on;
  const tab = activeTab();
  if (tab) syncContextMenu(tab);
}

// The context reading has no element of its own: the cog carries a dot when the
// window is nearly full and the popover shows the numbers.
function renderGauge(tab) {
  // One cog and one popover for every tab: a background tab must not paint
  // them (multi-tab restore used to clobber the active tab's numbers).
  // switchTab re-renders on activation, so skipping here loses nothing.
  if (tab !== activeTab()) return;
  syncContextMenu(tab);
}

// What the cog and the popover read of a tab. The cog's dot needs the reading
// alone; `full` adds what the open popover shows. The window is a number only
// when something named it (contextWindowSource): the popover never shows the
// fallback size _contextWindowFor() divides by.
function _contextMenuData(tab, { full = false } = {}) {
  const modelId = tab?.model || _getDefaultModel();
  const source = contextWindowSource({ reported: tab?.contextWindow || 0, models: _models, modelId });
  const data = { usage: tab?.usage || null, window: source ? _contextWindowFor(tab) : 0, source };
  if (!full) return data;
  const $mode = _panel?.querySelector('#cp-mode');
  return {
    ...data,
    modelLabel: catalogModel(_models, modelId)?.label || modelId || '',
    compacting: _compactingUI,
    running: !!tab.running,
    connected: tab.ws?.readyState === WebSocket.OPEN,
    mcpServers: tab.mcpServers || [],
    toolCounts: tab.mcpToolCounts || {},
    init: tab.init || null,
    slashCommands: (tab.slashCommands || []).length,
    sdkVersion: tab.sdkVersion || '',
    sessionId: tab.sessionId || '',
    folder: tab.init?.cwd || tab.project || '',
    // The mode as the project bar words it (it knows Bypass and "from settings").
    mode: ($mode && !$mode.hidden && $mode.querySelector('.cp-dd-label')?.textContent) || tab.permissionMode || '',
    account: [tab.accountInfo?.authMethod === 'apiKey' ? 'API key' : tab.accountInfo?.email, tab.accountInfo?.organization].filter(Boolean).join(' · '),
    flags: sessionFlags(tab.session, { toolPolicy: tab.toolPolicy, fastModeState: tab.fastModeState, account: tab.accountId, thinkingAlwaysOn: thinkingAlwaysOn(_tabModelRow(tab)) }),
    limit: tab.rateLimit?.text || '',
    backgroundTasks: (tab.backgroundWork || []).length,
    scheduled: Array.isArray(tab.sessionCrons) ? tab.sessionCrons.length : 0,
    turns: Number(tab.turns) || 0,
    cost: Number(tab.sessionCost) || 0,
  };
}

// The Compact button of the popover.
function _compactNow() {
  const tab = activeTab();
  if (!tab || !tab.ws || tab.ws.readyState !== WebSocket.OPEN) return;
  if (tab.running) { appendStatus(tab, 'Cannot compact while Claude is processing.'); return; }
  if (compactHolds(tab)) return; // a Compact is already under way: a second click does nothing
  tab.compacting = true;
  tab._compactSentAt = Date.now();
  _setCompactingUI(true);
  recordHookEvent(tab, 'PreCompact', 'starting compaction');
  _sendControl(tab, { type: 'compact' });
  _compactQueue.watch(tab); // prompts already in the queue wait for it too
  appendStatus(tab, 'Compacting context...');
}

function _contextMenuAction(tab, action) {
  if (action === 'compact') { _compactNow(); return; }
  if (action === 'breakdown') { _showContextUsage(tab); return; }
  if (action === 'mcp') { _showMcp(tab); return; }
  if (action === 'tasks') { _openTasks(tab); return; }
  if (action === 'session') {
    // The /session card, without spending what is typed in the input on it.
    const $input = _panel?.querySelector('#cp-input');
    const draft = $input?.value || '';
    runSlashCommand(tab, '/session');
    if ($input && draft && !$input.value) { $input.value = draft; $input.dispatchEvent(new Event('input')); }
  }
}

// ── File attachment ──
const _TEXT_EXTENSIONS = new Set([
  'txt','md','js','ts','jsx','tsx','json','html','css','scss','less','xml','svg',
  'py','rb','go','rs','java','c','cpp','h','hpp','cs','php','sh','bash','zsh',
  'yml','yaml','toml','ini','cfg','conf','env','gitignore','dockerignore',
  'sql','graphql','proto','csv','tsv','log','diff','patch','vue','svelte',
  'mjs','cjs','mts','cts','astro','mdx','rst','tex','lua','r','swift','kt',
  'dockerfile','makefile','cmake','gradle','bat','ps1','fish',
]);
function _isTextFile(name) {
  const ext = name.split('.').pop()?.toLowerCase() || '';
  return _TEXT_EXTENSIONS.has(ext) || !name.includes('.');
}

function buildPromptWithAttachments(tab, userText) {
  if (!tab.attachedFiles.length) return userText;
  const fileCount = tab.attachedFiles.length;
  const header = fileCount === 1
    ? `The user attached a file (${tab.attachedFiles[0].path || tab.attachedFiles[0].name}). Its content is provided below.\n\n`
    : `The user attached ${fileCount} files. Their contents are provided below.\n\n`;
  let prompt = header;
  for (const f of tab.attachedFiles) {
    const pathAttr = f.path || f.name;
    prompt += `<file path="${pathAttr}">\n${f.content}\n</file>\n\n`;
  }
  prompt += userText;
  tab.attachedFiles = [];
  updateAttachBadge();
  _panel?.querySelectorAll('.cp-file-chip, .cp-path-chip').forEach(c => c.remove());
  return prompt;
}

function updateAttachBadge() {
  const badge = _panel?.querySelector('.cp-attach-badge');
  if (badge) {
    const tab = activeTab();
    const count = (tab?.attachedFiles.length || 0) + (tab?.attachedImages.length || 0);
    badge.textContent = count || '';
    badge.hidden = !count;
  }
}

// ── WebSocket (per-tab) ──
function handleTabMsg(tab, msg) {
  // The bridge session that wrote this message's mode report is the one the tab
  // talks to now: noted on arrival, before the message may wait in the buffer.
  reportReceived(tab, msg);
  // Track WS activity for running timeout safety net
  tab._lastWsActivity = Date.now();
  // Discard stale messages from a killed process until terminal signal arrives
  if (tab._discardingOldSession) {
    if (msg.type === 'aborted' || msg.type === 'done') {
      tab._discardingOldSession = false;
    }
    return;
  }
  if (msg.type === 'control_request') console.log('[claude-panel] Got control_request msg:', msg.type, msg.request_id, msg.request?.subtype, msg.request?.tool_name);
  // Buffer ALL messages while user is being prompted (permission card or AskUserQuestion).
  // Nothing appears until the user interacts — only control_request passes through
  // so new permission cards can still queue up, and control_cancelled/reattach_result
  // must bypass too (they RESOLVE the pending state; buffering them deadlocks the card).
  // An MCP server's elicitation_complete resolves the URL card that is waiting
  // (bypassesPromptBuffer in cp/cp-events.js lists what passes).
  const _bufferBypass = bypassesPromptBuffer(msg);
  // A restored tab whose history is not loaded yet gets a live row (a wakeup, a background turn): its
  // history loads first and the message waits for it; any running history load holds them the same way.
  const gate = historyGate(tab, msg, _bufferBypass);
  if (gate === 'load') { tab._historyDeferred = false; loadSessionHistory(tab.sessionId, tab.messagesEl); }
  if (gate !== 'pass') {
    if (tab._msgBuffer.length < 500) tab._msgBuffer.push(msg);
    return;
  }
  // Also buffer while a chunked drain is in progress (or older messages still
  // queue) — without this, live events overtake buffered ones between slices.
  if ((tab._activePerm || tab.pendingAskRequestId || tab._draining || tab._msgBuffer.length) && !_bufferBypass) {
    if (tab._msgBuffer.length < 500) tab._msgBuffer.push(msg);
    return;
  }
  _processTabMsg(tab, msg);
}

// Budgeted drain — a permission card held for a minute can queue hundreds of
// messages; processing them in one synchronous loop froze the UI on Allow.
// setTimeout (not rAF) so the drain still progresses in hidden windows.
const MSG_DRAIN_BUDGET_VISIBLE = 25;
const MSG_DRAIN_BUDGET_HIDDEN = 200;

function _flushMsgBuffer(tab) {
  if (tab._draining) return;
  tab._draining = true;
  const step = () => {
    if (tab.closed) { tab._draining = false; return; }
    const budget = document.hidden ? MSG_DRAIN_BUDGET_HIDDEN : MSG_DRAIN_BUDGET_VISIBLE;
    let n = 0;
    while (tab._msgBuffer.length && n++ < budget) {
      // A drained message can re-arm a permission/ask prompt — stop and let
      // that flow's resolution resume the drain (its handlers call us again).
      if (tab._activePerm || tab.pendingAskRequestId || tab._historyHold) break;
      _processTabMsg(tab, tab._msgBuffer.shift());
    }
    // A history load holds the rest: it drains them when it is done.
    if (tab._msgBuffer.length && !tab._activePerm && !tab.pendingAskRequestId && !tab._historyHold) {
      setTimeout(step, 0);
    } else {
      tab._draining = false;
    }
  };
  step();
}

// The CLI's own word on the session (system/session_state_changed). `idle`
// means the turn is over: a tab that still shows it running a few seconds
// later, with nothing received since, lost the message that ends it.
const IDLE_STATE_GRACE_MS = 5000;
function _onSessionState(tab, state) {
  clearTimeout(tab._idleStateTimer);
  tab._idleStateTimer = null;
  if (state !== 'idle' || !tab.running) return;
  const seenAt = tab._lastWsActivity;
  tab._idleStateTimer = setTimeout(() => {
    tab._idleStateTimer = null;
    if (idleEndsTurn(tab, seenAt)) finishTab(tab, true);
  }, IDLE_STATE_GRACE_MS);
}

// ── Background tasks view (public/shared/bg-tasks/, cp/cp-bg-tasks.js) ──
// Per tab: a registry built from the session's own stream and rebuilt from its transcript, the view that takes
// the transcript's place, the header toggle and the pill's "⟳ N".
function _attachBg(tab) {
  attachClaudeBgTasks(tab, {
    storage, t,
    project: () => _historyProject(tab),
    onChange: () => {
      if (tab.pillEl) paintPillState(tab.pillEl, tab);
      if (tab === activeTab()) _paintBgButton(tab);
      markClaudeStaleCards(tab);
    },
    // The view's own Back: the tab shows its conversation again.
    onShownChange: (shown) => { if (!shown && tab === activeTab()) { tab._bgOpen = false; _paintBgButton(tab); } },
  });
  wireNoticeCardClicks(tab.messagesEl, (taskId) => _openBgView(tab, taskId));
}
function _bgHost() { return _panel?.querySelector('#cp-messages-container') || null; }
function _openBgView(tab, taskId = null) {
  if (!tab?.bg) return;
  tab._bgOpen = true;
  if (tab === activeTab()) tab.bg.show(_bgHost(), taskId);
  _paintBgButton(tab);
}
function _toggleBgView(tab) {
  if (!tab?.bg) return;
  if (tab._bgOpen && tab.bg.isShown()) { tab._bgOpen = false; tab.bg.hide(); _paintBgButton(tab); return; }
  _openBgView(tab);
}
// From a pill: the panel and the tab first, then the view.
function _openBgFromPill(tab) {
  const idx = _tabs.indexOf(tab);
  if (idx < 0) return;
  if (!_visible) toggleClaudePanel();
  switchTab(idx);
  focusSidepanel(PANEL_OWNER);
  _openBgView(tab);
}
function _syncBgView(active) {
  for (const t2 of _tabs) {
    if (!t2.bg) continue;
    if (t2 === active && t2._bgOpen) t2.bg.show(_bgHost());
    else if (t2.bg.isShown()) { const keep = t2._bgOpen; t2.bg.hide(); t2._bgOpen = keep; }
  }
  _paintBgButton(active);
}
function _paintBgButton(tab) {
  const btn = _panel?.querySelector('#cp-bg-btn');
  if (!btn) return;
  const counts = tab?.bg?.counts() || { running: 0, total: 0 };
  const open = !!(tab?._bgOpen && tab.bg?.isShown());
  btn.hidden = !counts.total && !open;
  btn.classList.toggle('active', open);
  btn.setAttribute('aria-pressed', String(open));
  const label = t('bgTasks.toggle') !== 'bgTasks.toggle' ? t('bgTasks.toggle') : 'Background tasks';
  btn.setAttribute('aria-label', label);
  btn.dataset.tooltip = label;
  paintBgBadge(btn, counts.running, { t, corner: true, onClick: () => _toggleBgView(tab) });
}
// The tab's session is known (a new one, a reattach): the list is that session's, rebuilt from its transcript.
// Once per session from an init (every turn sends one), and again at every reattach (`force`: a reload, a restart).
function _bgSessionSeen(tab, { force = false } = {}) {
  if (!tab?.bg || !tab.sessionId || keepsNothing(tab)) return;
  const same = tab._bgSession === tab.sessionId;
  if (tab._bgSession && !same) tab.bg.reset(`claude:${tab.sessionId}`);
  else tab.bg.setKey(`claude:${tab.sessionId}`);
  tab._bgSession = tab.sessionId;
  if (same && !force) return;
  tab.bg.rebuild().then(() => markClaudeStaleCards(tab)).catch(() => {});
}

// Background tasks the CLI is running for this tab after their turn ended
// (background_tasks_changed / reattach_result). Ambient ones — housekeeping,
// watchers — keep the session alive but stay out of the indicator.
function _setBackgroundWork(tab, tasks) {
  // The Background tasks view: the live set says what still runs.
  try { tab.bg?.onLive(tasks); } catch {}
  // A background command whose task id left the live list has ended.
  try { reconcileBgTasks(tab, tasks); } catch {}
  // The list is the authority: a task this tab has no entry for (the page was
  // reloaded while it ran) gets one, so /tasks can show and stop it.
  try { adoptLiveTasks(tab.tasks, tasks); } catch {}
  try { reconcileTasks(tab.tasks, tasks); } catch {}
  const before = Array.isArray(tab.backgroundWork) ? tab.backgroundWork.length : 0;
  tab.backgroundWork = (Array.isArray(tasks) ? tasks : [])
    .filter(t => t && !t.ambient)
    .map(t => ({ id: t.task_id, type: t.task_type || '', description: t.description || '' }));
  if (tab === activeTab()) { try { renderStatusline(tab); } catch {} }
  updatePillRunning(tab);
  // Saved as it changes: a reload with only this left running loads the panel to ask (saveTabs).
  if (tab.backgroundWork.length !== before) saveTabs();
}

function _processTabMsg(tab, msg) {
  switch (msg.type) {
    case 'engine': {
      // Server hello announcing which bridge engine drives this connection, and
      // what that engine supports (features newer than the running server stay hidden).
      const hello = applyEngineHello(tab, msg, {
        reconnect: () => { const old = tab.ws; tab.ws = null; try { old?.close(); } catch {} connectTab(tab); },
      });
      tab.capabilities = new Set(hello.capabilities);
      _paintTemporary(tab);
      // No engine attached: the tab keeps the mode it had, nothing can run anyway.
      if (hello.unavailable) { if (tab.running) finishTab(tab, true); break; }
      tab.sdkMode = hello.sdk;
      if (msg.sdkVersion) tab.sdkVersion = msg.sdkVersion;
      _refreshBypassPolicy(tab);
      if (tab === activeTab()) {
        renderStatusline(tab);
        populateModeDropdown(_panel?.querySelector('#cp-mode'), tab);
        _renderAccountMenu();
      }
      break;
    }
    case 'rewind_result':
      if (msg.ok) {
        appendStatus(tab, rewindResultText(msg));
        if (msg.userMessageUuid && tab.messagesEl) {
          // Dim everything after the anchor user message
          const anchor = tab.messagesEl.querySelector(`.msg-user[data-uuid="${CSS.escape(msg.userMessageUuid)}"]`);
          if (anchor) {
            let n = anchor.nextElementSibling;
            while (n) { n.classList.add('cp-rewound'); n = n.nextElementSibling; }
          }
        }
      } else {
        appendStatus(tab, `Rewind failed: ${msg.error || 'unknown error'}`);
      }
      break;
    case 'control_cancelled': {
      // Server cancelled a pending permission (interrupt/disconnect) — lock the card
      const card = tab.messagesEl?.querySelector(`[data-request-id="${CSS.escape(msg.request_id || '')}"]`);
      if (card) {
        card.classList.remove('active-perm');
        card.classList.add('resolved');
        card.querySelectorAll('button, textarea, input').forEach(n => { n.disabled = true; });
      }
      // A cancelled AskUserQuestion must release the ask state too
      if (tab.pendingAskRequestId === msg.request_id) {
        tab.pendingAskRequestId = null;
        tab.pendingAskBufferedAnswer = null;
        tab.askRenderedViaControl = false;
        tab.messagesEl?.querySelectorAll('.ask-card .ask-option, .ask-card .ask-text-input, .ask-submit').forEach(n => { n.disabled = true; });
      }
      if (tab._pendingPlan?.requestId === msg.request_id) tab._pendingPlan = null;
      if (tab._activePerm) { tab._activePerm = false; _showNextPerm(tab); }
      else _flushMsgBuffer(tab);
      updatePillRunning(tab);
      break;
    }
    case 'reattach_result': {
      const expectRunning = !!tab._reattachExpectRunning;
      tab._reattachExpectRunning = false;
      tab._wasRunning = false;
      if (msg.ok) {
        console.log('[claude-panel] Reattached to running process, session:', msg.sessionId);
        if (msg.sessionId) tab.sessionId = msg.sessionId;
        // The mode the reclaimed session is in, with the number of the latest
        // statement it applied. A pick made while the socket was down is said
        // to it now, before anything else is sent.
        _sessionSaysMode(tab, msg.mode, 'reattach', msg);
        // Orphan buffer overflowed while detached — rebuild transcript from JSONL
        if (msg.resynced && tab.sessionId) {
          tab._historyDeferred = false;
          try { loadSessionHistory(tab.sessionId, tab.messagesEl); } catch {}
        } else if (tab._historyDeferred && tab._historyDeferred === tab.sessionId) {
          // A restored tab not shown yet whose session is still live on the server: its history first.
          tab._historyDeferred = false;
          try { loadSessionHistory(tab.sessionId, tab.messagesEl); } catch {}
        }
        if (msg.running) {
          tab.sendStartedAt = Date.now();
          showThinking(tab);
          setRunning(tab, true);
        }
        // Prompts queued behind a Compact when the socket closed: the session is there.
        if (tab._queueWaits === 'session') _compactQueue.after(tab, 'reattached');
        _setBackgroundWork(tab, msg.backgroundTasks);
        _bgSessionSeen(tab, { force: true });
        // The wakeups scheduled for the session, with their schedule and prompt.
        if (Array.isArray(msg.sessionCronList)) tab.sessionCrons = msg.sessionCronList;
        // What "Always" granted in this session (the bridge's record).
        if (Array.isArray(msg.grantedRules)) tab.grantedRules = msg.grantedRules;
        if (tab === activeTab()) { try { renderStatusline(tab); } catch {} }
        saveTabs();
      } else {
        // Nothing to reclaim. Only a tab that was mid-turn when its socket dropped
        // has anything to finish — and not if a new turn already started on the
        // fresh socket. Idle tabs are left alone.
        _setBackgroundWork(tab, []);
        _bgSessionSeen(tab, { force: true });
        // The session is gone and so is what was known of its mode. A pick made
        // while the socket was down is said to the new one first.
        sessionForgotten(tab);
        if (tab.modeUnsent) _stateOwnMode(tab, { quiet: true });
        _paintMode(tab);
        if (expectRunning && !(tab.sendStartedAt > tab._reattachSentAt)) {
          console.log('[claude-panel] No orphan to reattach — the turn ended while disconnected');
          finishTab(tab, true);
          // A dispatched worker's session says what became of its run (resumed, or how it ended), not only this.
          _lostTurnLine(tab).then((line) => { if (!tab.closed) appendStatus(tab, line); });
        }
        // Prompts queued behind a Compact when the socket closed: nothing says it finished.
        if (tab._queueWaits === 'session') _compactQueue.after(tab, 'lost');
        saveTabs();
      }
      break;
    }
    case 'rewind_conversation_result': {
      const row = tab._rewindRow;
      tab._rewindRow = null;
      if (!msg.ok) { appendStatus(tab, `Could not rewind the conversation: ${msg.error || 'unknown error'}`); break; }
      // The model no longer has this prompt or anything after it: neither does the transcript.
      const text = row?.isConnected ? promptText(row) : '';
      if (row?.isConnected) removeFrom(row);
      appendStatus(tab, `Conversation rewound to before that message${Number.isFinite(msg.fileCount) ? `; ${msg.fileCount} file${msg.fileCount === 1 ? '' : 's'} restored` : ''}. The prompt is back in the input.`);
      if (text && tab === activeTab()) { const $input = _panel?.querySelector('#cp-input'); if ($input && !$input.value) { $input.value = text; autoResize(); } }
      scheduleSessionSnapshotSave(tab);
      break;
    }
    case 'session_response': {
      const pending = tab._sessionRequests?.get(msg.id);
      if (!pending) break;
      tab._sessionRequests.delete(msg.id);
      clearTimeout(pending.timer);
      if (msg.ok) pending.resolve(msg.data || {}); else pending.reject(Object.assign(new Error(msg.error || 'The request failed.'), { code: msg.code || '', data: msg.data || null }));
      break;
    }
    case 'task_control_result':
      // A Stop from the Background tasks view hears its answer there (and says it there).
      if (settleClaudeBgStop(tab, msg)) break;
      if (!msg.ok) appendStatus(tab, `${msg.action === 'stop_task' ? 'Could not stop the task' : 'Could not send it to the background'}: ${msg.error || 'unknown error'}`);
      else if (msg.action === 'background_tasks') appendStatus(tab, 'Sent to the background: it keeps running and reports back when done.');
      break;
    case 'reload_result': {
      const what = msg.what === 'plugins' ? 'plugins' : 'skills';
      if (!msg.ok) { appendStatus(tab, `Could not reload ${what}: ${msg.error || 'unknown error'}`); break; }
      appendStatus(tab, what === 'plugins'
        ? `Plugins reloaded: ${msg.count} loaded${msg.errorCount ? `, ${msg.errorCount} with errors (see /plugin)` : ''}.`
        : `Skills reloaded${Number.isFinite(msg.count) ? `: ${msg.count} command${msg.count === 1 ? '' : 's'} available` : ''}.`);
      break;
    }
    case 'turn_started':
      // The CLI began a turn on its own — a background agent finished, a
      // scheduled wakeup fired. Show it working; the turn's `done` finishes it.
      if (!tab.running) {
        tab.sendStartedAt = Date.now();
        showThinking(tab);
        setRunning(tab, true);
        saveTabs();
      }
      break;
    case 'event':
      // Synthetic hook events tied to CLI lifecycle
      if (msg.event?.type === 'system' && msg.event?.subtype === 'init') {
        recordHookEvent(tab, 'SessionStart', msg.event.session_id || '');
        recordHookEvent(tab, 'InstructionsLoaded', 'CLAUDE.md + settings');
      }
      if (msg.event?.type === 'result') {
        recordHookEvent(tab, 'Stop', msg.event.subtype || 'turn end');
      }
      // An automation run's events carry no mode into this tab, and what the
      // run does (its EnterPlanMode) is not written as this tab's plan mode:
      // runEvent() in cp/cp-permission-model.js, and `_runEvent` while one is handled.
      if (msg.fromRun === true) { tab._runEvent = true; try { handleTabEvent(tab, runEvent(tab, msg.event)); } finally { tab._runEvent = false; } }
      else handleTabEvent(tab, msg.event);
      break;
    case 'control_request':
      if (msg.request?.subtype === 'permission_request' || msg.request?.subtype === 'can_use_tool') {
        recordHookEvent(tab, 'PermissionRequest', msg.request?.tool_name || '');
      }
      handleControlRequest(tab, msg); break;
    case 'stderr': if (msg.text?.trim()) appendStatus(tab, msg.text.trim()); break;
    case 'done':
      finishTab(tab, !tab.running);
      if (tab.compacting) {
        recordHookEvent(tab, 'PostCompact', 'context compressed');
        tab.compacting = false;
        if (tab === activeTab()) _setCompactingUI(false);
      }
      // Queue: auto-advance to next message
      if (tab.queue.length > 0 && !tab.queuePaused) {
        setTimeout(() => advanceQueue(tab), 300);
      } else if (tab.queue.length === 0 && tab._queueWasActive) {
        tab._queueWasActive = false;
        appendStatus(tab, 'Queue complete');
      }
      break;
    case 'aborted':
      tab._abortedAt = Date.now(); // the interrupt's own result follows; it is not a failure
      finishTab(tab, !!tab._btwPending);
      if (tab.compacting) { tab.compacting = false; if (tab === activeTab()) _setCompactingUI(false); }
      // /btw: if there's a pending message, send it immediately instead of showing "Aborted"
      if (tab._btwPending) {
        const btw = tab._btwPending;
        tab._btwPending = null;
        const $project = _panel?.querySelector('#cp-project');
        const $model = _panel?.querySelector('#cp-model');
        tab.sendStartedAt = Date.now(); showThinking(tab); setRunning(tab, true);
        // Restore files from btw snapshot so buildPromptWithAttachments can process them
        if (btw.files) tab.attachedFiles = btw.files;
        let prompt = buildPromptWithAttachments(tab, btw.text);
        const btwMsg = {
          type: 'query', prompt,
          cwd: ddGetValue($project) || undefined,
          sessionId: tab.sessionId || undefined,
          model: _getModelId() || undefined,
          effort: _getEffort() || undefined,
          windowId: _windowId,
        };
        _applySessionOptions(tab, btwMsg);
        if (btw.images) {
          btwMsg.images = btw.images.map(i => ({ base64: i.base64, mediaType: i.mediaType }));
          tab.attachedImages = [];
          updateAttachBadge();
          const preview = _panel?.querySelector('#cp-image-preview');
          if (preview) preview.innerHTML = '';
        }
        tab.ws.send(JSON.stringify(btwMsg));
      } else {
        appendStatus(tab, 'Aborted.');
        // Queue: advance after abort if no /btw pending
        if (tab.queue.length > 0 && !tab.queuePaused) {
          setTimeout(() => advanceQueue(tab), 300);
        }
      }
      break;
    case 'temporary_ended':
      // The bridge: this temporary chat's session has stopped, and it cannot be resumed.
      _temporaryOver(tab, 'process');
      break;
    case 'error':
      finishTab(tab, true);
      // Prompts queued behind a Compact are not sent after an error: the queue is stopped, with the reason.
      if (tab._queueWaits === 'compact') _compactQueue.after(tab, 'failed');
      if (tab.compacting) { tab.compacting = false; if (tab === activeTab()) _setCompactingUI(false); }
      // (A temporary chat the bridge no longer has: the error says so, the tab is marked.)
      if (msg.code === 'temporary_ended') _temporaryOver(tab, 'gone', { quiet: true });
      // The engine hello already put the reason (and a retry) in the transcript.
      if (msg.code === 'engine_unavailable' && tab.engineError) {
        const row = tab.messagesEl?.querySelector('.cp-engine-error');
        if (row) { tab.messagesEl.appendChild(row); if (tab === activeTab()) scrollEnd(); }
        break;
      }
      appendError(tab, msg.message);
      // The tab's account is gone, or belongs to another conversation: the accounts card is where to choose.
      if (msg.code === 'account_unavailable' || msg.code === 'account_change_refused') _showAccounts(tab);
      notify('panel', NOTIF_TYPE.ERROR, tab.label || 'Claude Code', { tabId: tab.id });
      if (typeof msg.message === 'string' && /Claude CLI not found|ENOENT/i.test(msg.message)) {
        flagClaudeCliInstallFailure(msg.message);
      }
      break;
    default:
      // A wire message this panel version does not know (newer server).
      noteUnhandledEvent(tab, `ws:${msg.type}`);
  }
}

function handleTabEvent(tab, ev) {
  if (!ev?.type) return;
  // A call running past 30 s gets a heartbeat whose parent_tool_use_id is the call
  // itself, not a subagent: it is progress of that call, never a subagent's card
  // (tool-heartbeat.js).
  ev = normalizeToolHeartbeat(ev);

  // ── Subagent scope routing (SDK engine) ──
  // Messages emitted by a Task subagent carry parent_tool_use_id; route them to
  // the agent card's nested feed via a prototype-inheriting scope so all the
  // renderers below work unchanged.
  const _parentId = ev.parent_tool_use_id || ev.message?.parent_tool_use_id || null;
  const scope = _parentId ? ensureAgentScope(tab, _parentId) : tab;
  // The Background tasks registry (public/shared/bg-tasks/): calls, results, notices, the live set.
  let _bgCards = [];
  try { _bgCards = tab.bg ? tab.bg.onEvent(ev) : []; } catch { _bgCards = []; }

  // ── New SDK-engine event types ──
  if (ev.type === 'mode_behind') {
    // The bridge dropped a statement of this tab's as older than the one it holds
    // (the page's saved number was lost): the tab takes the number and says its mode again.
    if (statementDropped(tab, ev.modeSeq)) { _stateOwnMode(tab, { quiet: true }); saveTabs(); }
    return;
  }
  if (ev.type === 'mode_state') {
    // What the session is in changed and nothing else said so (a switch the CLI
    // acknowledged, one that failed, the process ending): never a line here.
    _sessionSaysMode(tab, ev.mode, 'mode_state', ev);
    return;
  }
  if (ev.type === 'mode_changed') {
    // The bridge's word on this tab's mode (_sessionSaysMode). One that is
    // older than the tab's latest statement, and a Bypass this tab did not
    // choose, change nothing and say nothing.
    const quiet = Number.isSafeInteger(ev.modeSeq) && tab._quietSeq === ev.modeSeq;
    const verdict = _sessionSaysMode(tab, ev.mode, 'mode_changed', ev);
    if (verdict.taken && ev.mode) {
      // (The tab's mode is the one the session holds for it: while the switch to it is under way, `switching` names it.)
      const said = ev.switching || ev.mode;
      // A switch that was refused or undone comes with the reason (Bypass turned
      // off by the user's settings, or switched on by something that is not them).
      if (ev.reason) appendWarn(tab, `${String(ev.reason)} This tab is in ${MODE_LABELS[said] || said}.`);
      else if (quiet) { /* the tab said its mode again and the session confirms it: nothing new */ }
      else if (said === BYPASS_MODE) appendWarn(tab, 'Permission mode: Bypass. Every tool runs without asking in this tab, until you pick another mode.');
      else appendStatus(tab, `Permission mode: ${MODE_LABELS[said] || said}${ev.fromSettings === true ? ' (from your Claude Code settings)' : ''}`);
      saveTabs();
    }
    return;
  }
  if (ev.type === 'subagent') {
    if (ev.subtype === 'background' && ev.tool_use_id) {
      // Launched into the background: its tool_result is only a placeholder.
      markAgentBackground(tab, ev.tool_use_id);
    } else if (ev.subtype === 'stop' && ev.tool_use_id) {
      // Authoritative end: the agent returned, reported back from the
      // background, or died with the CLI process.
      finalizeAgentCard(tab, ev.tool_use_id, {
        isError: !!ev.is_error, resultText: ev.summary || '', status: ev.status || '', force: true,
      });
    }
    return;
  }
  if (ev.type === 'system' && ev.subtype === 'background_tasks_changed') {
    _setBackgroundWork(tab, ev.tasks);
    return;
  }
  if (ev.type === 'user') {
    // SDK replays our own user messages with uuids — stamp the latest un-stamped
    // user row so the rewind affordance can target it. Tool results inside user
    // messages arrive separately as synthetic tool_result events from the bridge.
    if (!_parentId && ev.uuid && Array.isArray(ev.message?.content)) {
      const hasText = ev.message.content.some(b => b?.type === 'text' || typeof b === 'string');
      const isToolResultOnly = ev.message.content.every(b => b?.type === 'tool_result');
      if (hasText && !isToolResultOnly) _stampUserMessageUuid(tab, ev.uuid);
    }
    // A turn nobody typed: say what started it (a background task reporting
    // back, a scheduled wakeup, another session).
    if (!_parentId && _bgCards.length) {
      tab._lastOriginUuid = ev.uuid || tab._lastOriginUuid;
      for (const { view } of _bgCards) { if (view) tab.messagesEl?.appendChild(tab.bg.card(view)); }
      if (tab === activeTab()) scrollEnd();
    } else if (!_parentId && ev.origin && ev.origin.kind !== 'human') {
      const from = describeOrigin(ev.origin);
      if (from && tab._lastOriginUuid !== (ev.uuid || from)) {
        tab._lastOriginUuid = ev.uuid || from;
        const el = appendStatus(tab, from);
        if (el) el.classList.add('cp-row-notice');
      }
    }
    // The tool's typed output rides on this message (tool_use_result), next to
    // the result block. Keep it for the synthetic tool_result event that follows.
    if (ev.tool_use_result != null && Array.isArray(ev.message?.content)) {
      const results = ev.message.content.filter(b => b?.type === 'tool_result' && b.tool_use_id);
      if (results.length === 1) {
        tab._typedResults = tab._typedResults || new Map();
        tab._typedResults.set(results[0].tool_use_id, ev.tool_use_result);
        if (tab._typedResults.size > 64) tab._typedResults.delete(tab._typedResults.keys().next().value);
      }
    }
    return;
  }
  if (ev.type === 'system' && ev.subtype === 'commands_list') {
    _setSlashCommands(tab, ev.commands);
    return;
  }
  if (ev.type === 'system' && ev.subtype === 'mcp_status') {
    if (Array.isArray(ev.servers)) {
      tab.mcpServers = ev.servers;
      if (tab === activeTab()) renderStatusline(tab);
    }
    return;
  }
  if (ev.type === 'system' && ev.subtype === 'retry') {
    appendStatus(tab, ev.message || 'Retrying…');
    return;
  }
  // Non-fatal runtime notices (e.g. a session setting that could not be
  // applied, or where this session's debug log is written). The session
  // continues — this must not render as a fatal error.
  if (ev.type === 'system' && ev.subtype === 'runtime_notice') {
    if (ev.level === 'error') appendError(tab, ev.message || 'Runtime error');
    else if (ev.level === 'info') appendStatus(tab, ev.message || 'Runtime notice');
    else appendWarn(tab, ev.message || 'Runtime notice');
    return;
  }

  if (ev.type === 'system' && (ev.subtype === 'compact' || ev.subtype === 'compact_started')) {
    _compactStarted(tab);
    return;
  }
  if (ev.type === 'system' && ev.subtype === 'compact_boundary') {
    // What the compaction did (trigger, tokens before and after), on its own row
    // even when no "compacting" line preceded it.
    renderCompactBoundary(tab, ev);
    if (tab === activeTab()) scrollEnd();
    return;
  }
  if (ev.type === 'system' && ev.subtype === 'compact_detected') {
    // Auto-compact detected via token count drop — show status + clear compacting UI
    tab.compacting = false;
    if (tab === activeTab()) _setCompactingUI(false);
    const $msgs = tab.messagesEl;
    if ($msgs) {
      let el = $msgs.querySelector('.msg-compact-status');
      if (!el) {
        el = document.createElement('div');
        el.className = 'msg-status msg-compact-status';
        $msgs.appendChild(el);
      }
      el.textContent = ev.message || 'Context auto-compacted';
    }
    if (tab === activeTab()) scrollEnd();
    return;
  }
  if (ev.type === 'system' && ev.subtype === 'session_reset') {
    // Server auto-retried without --resume because the session was deleted
    tab.sessionId = null;
    tab.label = 'New chat';
    updatePillLabel(tab);
    if (tab === activeTab()) {
      const btn = _panel?.querySelector('.cp-session-label');
      if (btn) btn.textContent = tab.label;
    }
    saveTabs();
    appendStatus(tab, ev.message || 'Session reset — starting fresh.');
    return;
  }
  if (ev.type === 'system' && ev.subtype === 'plan_file_written') {
    // Server-side ExitPlanMode hook authored the plan file. Arrives BEFORE the
    // assistant event so renderAssistant's eager capture sees planFilePath set
    // and skips its redundant POST.
    // (Not for an automation run's event: its plan is not this tab's.)
    if (ev.path && !tab._runEvent) {
      tab.planFilePath = ev.path;
      saveTabs();
    }
    return;
  }
  if (ev.type === 'system' && ev.subtype === 'init') {
    // SDK init carries live capabilities — feed the statusline + slash hints.
    // The whole message is kept for /status (model, CLI version, credential, plugins).
    tab.init = readInit(ev);
    tab.mcpToolCounts = mcpToolCounts(ev.tools);
    _noteFastModeState(tab, ev);
    if (tab.init.pluginErrors.length) {
      // Sent with every turn's init: report a given set of load errors once.
      const sig = tab.init.pluginErrors.map(e => `${e.plugin}:${e.message}`).join('|');
      if (tab._pluginErrorSig !== sig) {
        tab._pluginErrorSig = sig;
        appendWarn(tab, tab.init.pluginErrors.map(e => `Plugin ${e.plugin || '(unnamed)'} did not load cleanly: ${e.message || e.type}`).join('\n'));
      }
    }
    if (Array.isArray(ev.mcp_servers)) {
      tab.mcpServers = ev.mcp_servers;
      if (tab === activeTab()) renderStatusline(tab);
    }
    if (ev.permissionMode) _sessionSaysMode(tab, ev.permissionMode, 'init', ev);
    if (Array.isArray(ev.slash_commands) && ev.slash_commands.length && !tab.slashCommands.length) {
      tab.slashCommands = ev.slash_commands.map(name => (typeof name === 'string' ? { name } : name));
    }
    if (ev.session_id) {
      if (!tab.sessionId) tab._freshSessionId = ev.session_id;
      tab.sessionId = ev.session_id;
      _bgSessionSeen(tab);
      if (tab.pendingLabel && !keepsNothing(tab)) {
        storage.setItem(LABEL_PREFIX + ev.session_id, tab.pendingLabel);
        tab.label = tab.pendingLabel;
        tab.pendingLabel = null;
        updatePillLabel(tab);
      } else if (tab.label === 'New chat') {
        const label = getLabel(ev.session_id);
        tab.label = label || ev.session_id.slice(0, 8) + '...';
        updatePillLabel(tab);
      }
      if (tab === activeTab()) {
        const btn = _panel?.querySelector('.cp-session-label');
        if (btn) btn.textContent = tab.label;
      }
      saveTabs();
    }
    return;
  }
  if (ev.type === 'stream_event' && ev.event) {
    handleStreamDelta(scope, ev.event);
    return;
  }
  if (ev.type === 'assistant' && ev.message) {
    if (ev.message.usage) {
      // scope.usage is the root tab's object only for root-scope events; agent
      // scopes carry their own copy so subagent usage never skews the gauge.
      const u = ev.message.usage;
      // Synthetic messages ("No response requested.", API errors) have model
      // "<synthetic>" and all-zero usage — they say nothing about the context.
      if ((u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0) > 0) {
        scope.usage.inputTokens = u.input_tokens ?? scope.usage.inputTokens;
        scope.usage.outputTokens = u.output_tokens ?? scope.usage.outputTokens;
        scope.usage.cacheRead = u.cache_read_input_tokens ?? scope.usage.cacheRead;
        scope.usage.cacheWrite = u.cache_creation_input_tokens ?? scope.usage.cacheWrite;
        if (scope === tab && ev.message.model) tab.mainModel = ev.message.model;
      }
      if (tab.compacting && scope === tab) {
        tab.compacting = false;
        if (tab === activeTab()) _setCompactingUI(false);
      }
      if (scope === tab && tab === activeTab()) renderGauge(tab);
    }
    // A synthetic message that carries the turn's API error: the result repeats
    // its text, and must not print it a second time.
    if (ev.error && scope === tab) tab._assistantErrorShown = true;
    renderAssistant(scope, ev.message);
    if (scope === tab && Array.isArray(ev.message.content) && ev.message.content.some(b => b?.type === 'text' && (b.text || '').trim())) tab._turnOutputShown = true;
    // Wrapper state: wire uuid (for retractions), typed error, interrupted / cut off.
    try { annotateAssistantRow(tab, scope, ev); } catch (err) { console.warn('[claude-panel] annotate failed:', err); }
    // Reposition thinking indicator to bottom (stays visible while running)
    // appendChild on an existing child moves it atomically — no separate remove() needed
    if (tab.thinkingEl && tab.running && tab.thinkingEl !== tab.messagesEl.lastElementChild) {
      tab.messagesEl.appendChild(tab.thinkingEl);
      if (tab === activeTab()) scrollEnd();
    }
    return;
  }
  if (ev.type === 'tool_result') {
    if (ev.tool_use_result == null && tab._typedResults?.has(ev.tool_use_id)) {
      ev = { ...ev, tool_use_result: tab._typedResults.get(ev.tool_use_id) };
      tab._typedResults.delete(ev.tool_use_id);
    }
    updateToolResult(scope, ev);
    scheduleSessionSnapshotSave(tab);
    // Re-show thinking — Claude is processing the tool result
    if (tab.running && !tab.pendingAsk) showThinking(tab);
    return;
  }
  if (ev.type === 'result') {
    // Why the turn ended: max turns, spend limit, execution or startup failure,
    // an API error. The result an interrupt produces is not a failure.
    const outcome = describeResult(ev, {
      recentlyAborted: Date.now() - (tab._abortedAt || 0) < 15_000,
      assistantErrorShown: !!tab._assistantErrorShown,
    });
    tab._assistantErrorShown = false;
    const isError = outcome.isError;
    _noteFastModeState(tab, ev);
    // A pass-through slash command can answer through the result text alone.
    renderLocalCommandResult(tab, localCommandOutput(ev));
    tab._turnOutputShown = false;
    markDeniedFromResult(tab, ev.permission_denials);
    if (outcome.text) appendError(tab, outcome.text);
    // Duration, steps, tokens and cost of this turn (modelUsage is cumulative: difference it).
    // The baseline is the previous result of the same session; a session born in
    // this tab starts from zero; a resumed one has no baseline for its first result.
    const usageSid = ev.session_id || tab.sessionId || '';
    const usageBase = tab._modelUsagePrev?.sid === usageSid ? tab._modelUsagePrev.usage
      : (tab._freshSessionId === usageSid ? {} : null);
    const footer = describeTurnFooter(ev, usageBase, { stopReason: tab._streamStopReason, noBaseline: usageBase === null });
    tab._modelUsagePrev = { sid: usageSid, usage: footer.next };
    tab._streamStopReason = null;
    if (!outcome.aborted) appendTurnFooter(tab, footer);
    endTurnRows(tab);
    finishTab(tab, true);
    if (isError) notify('panel', NOTIF_TYPE.ERROR, tab.label || 'Claude Code', { tabId: tab.id });
    else if (outcome.notify === 'done') notify('panel', NOTIF_TYPE.DONE, tab.label || 'Claude Code', { tabId: tab.id });
    tab.turns++;
    // NOTE: result.usage is CUMULATIVE across all API calls in this CLI process,
    // not the current context window state. Do NOT update tab.usage from it —
    // the gauge already gets correct per-turn values from assistant/message_start events.
    if (ev.usage) {
      if (tab.compacting) {
        tab.compacting = false;
        if (tab === activeTab()) _setCompactingUI(false);
      }
    }
    // The CLI reports the real window per model; take the main loop's entry. A model
    // picked mid-turn applies from the next turn, so this result describes the old one.
    if (ev.modelUsage && !tab._modelChangedMidTurn) {
      const cw = mainLoopContextWindow(ev.modelUsage, tab.mainModel, catalogModel(_models, tab.model));
      if (cw > 0) {
        tab.contextWindow = cw;
        if (tab === activeTab()) renderGauge(tab);
      }
    }
    tab._modelChangedMidTurn = false;
    if (ev.total_cost_usd != null) {
      const prevCost = tab.sessionCost;
      tab.sessionCost = ev.total_cost_usd;
      const delta = ev.total_cost_usd - prevCost;
      if (delta > 0) _totalCost += delta;
      if (tab === activeTab()) {
        _updateCostLabel();
        const $cost = _panel?.querySelector('#cp-cost');
        if ($cost) { $cost.classList.add('flash'); setTimeout(() => $cost.classList.remove('flash'), 800); }
      }
      emit('cost:updated', { amount: delta > 0 ? delta : 0, total: _totalCost, sessionCost: tab.sessionCost });
      saveTabs();
    }
    if (ev.session_id) { tab.sessionId = ev.session_id; saveTabs(); }
    // Post-plan actions shown only on 'done' (handleTabMsg), not mid-stream
    return;
  }
  // Everything the branches above did not consume.
  renderSdkEvent(tab, scope, ev);
}

// ── Incremental streaming markdown ──
// Re-parsing the FULL accumulated buffer on every throttle tick is O(n²) over
// a long answer and rebuilds the entire message subtree each time. Instead we
// split the buffer at the last "stable" block boundary: stable blocks are
// parsed ONCE into permanent child nodes of .msg-body, and only the open tail
// (typically the last paragraph) re-parses per tick. The final render at
// block/message stop is still one full parse of the whole buffer, so the
// finished DOM is byte-identical to the pre-incremental output regardless of
// any seam the boundary heuristic might introduce mid-stream.

function _rootOf(tab) {
  return tab?._agentScope ? (tab._rootTab || Object.getPrototypeOf(tab)) : tab;
}

// Largest index B ≤ text.length - minTail such that text.slice(0, B) ends just
// after a blank line OUTSIDE any code fence, and the line starting at B does
// not continue a multi-block construct (list/indent/quote/table) whose
// rendering would differ if parsed apart from what precedes it. Returns `from`
// when no better boundary exists. `from` must itself be a valid boundary
// (start of text or a previously returned value) so fence state can start
// closed.
function _findStableBoundary(text, from = 0, minTail = 120) {
  let best = from;
  let inFence = false, fenceChar = '', fenceLen = 0;
  let pos = from;
  let prevBlank = false;
  const limit = text.length - minTail;
  while (pos < limit) {
    const nl = text.indexOf('\n', pos);
    if (nl === -1) break;
    const line = text.slice(pos, nl);
    const trimmed = line.replace(/^[ \t]+/, '');
    const fence = /^(`{3,}|~{3,})/.exec(trimmed);
    if (fence) {
      if (!inFence) { inFence = true; fenceChar = fence[1][0]; fenceLen = fence[1].length; }
      else if (fence[1][0] === fenceChar && fence[1].length >= fenceLen) { inFence = false; }
    }
    const lineStart = pos;
    const isBlank = trimmed === '';
    pos = nl + 1;
    if (inFence) { prevBlank = false; continue; }
    if (prevBlank && !isBlank && lineStart <= limit) {
      // Candidate boundary at lineStart. Reject when the new line looks like a
      // continuation: leading whitespace (indented code / nested list), list
      // markers (a loose list split in two renders differently), blockquote,
      // or table rows. Conservative rejections only delay promotion.
      const continuation = /^[ \t]/.test(line) || /^([-*+] |\d{1,9}[.)] |>|\|)/.test(trimmed);
      if (!continuation) best = lineStart;
    }
    prevBlank = isBlank;
  }
  return best;
}

// One incremental tick: promote newly-stabilized blocks (parsed once), then
// re-render only the open tail. Falls back to the legacy full render on any
// error or when marked.js hasn't loaded (md() is then a plain-text escape).
function _renderStreamTick(tab) {
  const s = tab._stream;
  if (!s?.bodyEl) return;
  if (!_marked) {
    s.bodyEl.innerHTML = md(s.textBuf);
    s.stableLen = 0; s.stableNodes = 0;
    return;
  }
  try {
    const prevStable = s.stableLen || 0;
    const newStable = _findStableBoundary(s.textBuf, prevStable);
    // Drop the volatile tail nodes — everything past the stable prefix.
    while (s.bodyEl.childNodes.length > (s.stableNodes || 0)) s.bodyEl.lastChild.remove();
    if (newStable > prevStable) {
      const tpl = document.createElement('template');
      tpl.innerHTML = md(s.textBuf.slice(prevStable, newStable));
      s.bodyEl.appendChild(tpl.content);
      s.stableNodes = s.bodyEl.childNodes.length;
      s.stableLen = newStable;
    }
    const tail = s.textBuf.slice(s.stableLen || 0);
    if (tail) {
      const tpl = document.createElement('template');
      tpl.innerHTML = md(tail);
      s.bodyEl.appendChild(tpl.content);
    }
  } catch {
    s.bodyEl.innerHTML = md(s.textBuf);
    s.stableLen = 0; s.stableNodes = 0;
  }
}

// Final full render — exact legacy behavior, shared by content_block_stop and
// message_stop. Guarantees the finished DOM matches a single whole-buffer parse.
function _flushStreamRender(tab) {
  const s = tab._stream;
  if (!s) return;
  if (s.mdTimer) { clearTimeout(s.mdTimer); s.mdTimer = null; }
  s.pendingRender = false;
  if (s.bodyEl && s.textBuf.trim()) {
    s.bodyEl._rawMd = s.textBuf;
    s.bodyEl.innerHTML = md(s.textBuf);
    linkifyFilePaths(s.bodyEl);
    addCopyButtons(s.bodyEl);
  }
  s.stableLen = 0; s.stableNodes = 0;
}

// ── Stream event handler — renders text as it arrives from the API ──
function handleStreamDelta(tab, apiEvent) {
  const $msgs = tab.messagesEl;
  if (!$msgs) return;
  const evType = apiEvent.type;

  if (evType === 'message_start') {
    // Initialize stream state early — element created on first content_block_start
    const msgId = apiEvent.message?.id || null;
    tab._stream = { el: null, textBuf: '', thinkBuf: '', bodyEl: null, thinkEl: null, blockIdx: -1, blockType: null, mdTimer: null, msgId, stableLen: 0, stableNodes: 0, pendingRender: false };
    // Agent scopes inherit thinkTimerInterval through the prototype — calling
    // hideThinking on them would clear the ROOT tab's thinking indicator.
    if (!tab._agentScope) hideThinking(tab);
    // Extract usage from message_start for real-time gauge updates during streaming
    if (apiEvent.message?.usage) {
      const u = apiEvent.message.usage;
      tab.usage.inputTokens = u.input_tokens ?? tab.usage.inputTokens;
      tab.usage.outputTokens = u.output_tokens ?? tab.usage.outputTokens;
      tab.usage.cacheRead = u.cache_read_input_tokens ?? tab.usage.cacheRead;
      tab.usage.cacheWrite = u.cache_creation_input_tokens ?? tab.usage.cacheWrite;
      if (tab === activeTab()) renderGauge(tab);
    }
    return;
  }

  if (evType === 'message_delta') {
    // Extract cumulative output tokens from message_delta for real-time gauge
    if (apiEvent.usage?.output_tokens != null) {
      tab.usage.outputTokens = apiEvent.usage.output_tokens;
      if (tab === activeTab()) renderGauge(tab);
    }
    // Why the message stopped (max_tokens = cut off); the turn footer reports it.
    if (apiEvent.delta?.stop_reason && !tab._agentScope) tab._streamStopReason = apiEvent.delta.stop_reason;
    return;
  }

  if (evType === 'message_stop') {
    // Finalize: one full whole-buffer render (exact legacy output)
    _flushStreamRender(tab);
    if (tab._stream?.el) {
      const removed = _cleanupEmptyAssistantRow(tab._stream.el);
      if (removed) {
        if (tab.currentMsgEl === tab._stream.el) { tab.currentMsgEl = null; tab.currentMsgId = null; }
        tab._stream.el = null;
      }
    }
    tab._stream = null;
    return;
  }

  if (evType === 'content_block_start') {
    if (!tab._stream) tab._stream = { el: null, textBuf: '', thinkBuf: '', bodyEl: null, thinkEl: null, blockIdx: -1, blockType: null, mdTimer: null, stableLen: 0, stableNodes: 0, pendingRender: false };
    tab._stream.blockIdx = apiEvent.index ?? (tab._stream.blockIdx + 1);
    tab._stream.blockType = apiEvent.content_block?.type || null;

    // Eager tool stubs: a lightweight pulsing ghost card appears the moment the
    // model opens a tool_use block; renderAssistant swaps it for the real card
    // (with full input) when the complete message arrives. No buildTool side
    // effects fire for ghosts.
    if (tab._stream.blockType === 'tool_use' && apiEvent.content_block?.id && apiEvent.content_block?.name !== 'AskUserQuestion') {
      // A message that opens with a tool call, right after a row of tool calls: the same row.
      const joined = !tab._stream.el ? toolRunRow(tab) : null;
      if (joined) {
        tab._stream.el = joined;
        tab._stream.joined = true;
        if (tab._stream.msgId) { tab.currentMsgId = tab._stream.msgId; tab.currentMsgEl = joined; tab._joinedMsgId = tab._stream.msgId; }
      }
      if (!tab._stream.el) {
        const el = document.createElement('div');
        el.className = 'msg msg-assistant';
        const avatar = document.createElement('div');
        avatar.className = 'msg-avatar';
        avatar.innerHTML = CLAUDE_ICON;
        el.appendChild(avatar);
        const wrapEl = document.createElement('div');
        wrapEl.className = 'msg-content';
        el.appendChild(wrapEl);
        $msgs.appendChild(el);
        pruneMessages($msgs);
        tab._stream.el = el;
        if (tab._stream.msgId) { tab.currentMsgId = tab._stream.msgId; tab.currentMsgEl = el; }
      }
      const wrapEl = tab._stream.el.querySelector('.msg-content');
      const cb = apiEvent.content_block;
      noteToolInputStart(tab._stream, tab._stream.blockIdx, cb);
      if (wrapEl && !wrapEl.querySelector(`.tool-card[data-tool-id="${CSS.escape(cb.id)}"]`)) {
        const ghost = document.createElement('div');
        ghost.className = 'tool-card tool-streaming';
        ghost.dataset.toolId = cb.id;
        ghost.dataset.toolName = cb.name || '';
        const sbMeta = getSynaBunMeta(cb.name);
        if (sbMeta) ghost.classList.add('synabun-card');
        ghost.innerHTML = sbMeta
          ? `<div class="tool-hdr synabun-hdr"><span class="tool-icon synabun-icon">${SYNABUN_LOGO_ICON}</span><span class="tool-name synabun-name">${esc(sbMeta.label)}</span><span class="tool-detail">…</span></div>`
          : `<div class="tool-hdr"><span class="tool-icon">${toolIconSvg(cb.name)}</span><span class="tool-name">${esc(cb.name || 'tool')}</span><span class="tool-detail">…</span></div>`;
        wrapEl.appendChild(ghost);
        try { if (!tab._agentScope) setActivity(tab, cpActivityVerb(cb.name, {})); } catch {}
        if (tab === activeTab()) scrollEnd();
      }
      return;
    }

    // Only thinking blocks get a stream skeleton eagerly — they always have
    // content. thinking-with-effort-off is handled by
    // renderAssistant. Text blocks defer row/body creation to content_block_delta
    // so a model that opens a text block and pivots to a tool call without
    // emitting visible text doesn't leave a blank avatar row behind.
    const isThinkingRenderable = tab._stream.blockType === 'thinking' && _showsThinking();
    if (!isThinkingRenderable) return;

    if (!tab._stream.el) {
      const el = document.createElement('div');
      el.className = 'msg msg-assistant';
      const avatar = document.createElement('div');
      avatar.className = 'msg-avatar';
      avatar.innerHTML = CLAUDE_ICON;
      el.appendChild(avatar);
      const wrap = document.createElement('div');
      wrap.className = 'msg-content';
      el.appendChild(wrap);
      $msgs.appendChild(el);
      pruneMessages($msgs);
      tab._stream.el = el;
      // Wire this as the current message so renderAssistant dedup finds it
      if (tab._stream.msgId) { tab.currentMsgId = tab._stream.msgId; tab.currentMsgEl = el; }
    }

    const wrap = tab._stream.el.querySelector('.msg-content');

    if (!tab._stream.thinkEl) {
      const thinkEl = document.createElement('details');
      thinkEl.className = 'msg-thinking';
      thinkEl.innerHTML = `<summary><span class="msg-thinking-icon">${THINKING_ICON}</span><span class="msg-thinking-label">Thinking</span><span class="msg-thinking-chevron">&#x203A;</span></summary><div class="msg-thinking-content"></div>`;
      wrap.insertBefore(thinkEl, wrap.firstChild);
      tab._stream.thinkEl = thinkEl;
      // Cache the content element — querySelector per thinking token adds up
      tab._stream.thinkContentEl = thinkEl.querySelector('.msg-thinking-content');
    }
    return;
  }

  if (evType === 'content_block_delta') {
    if (!tab._stream) return;
    const delta = apiEvent.delta;
    if (!delta) return;

    // The tool call's input as the model types it: preview it on the ghost card.
    if (delta.type === 'input_json_delta') {
      noteToolInputDelta(tab._stream, apiEvent.index ?? tab._stream.blockIdx, delta.partial_json);
      return;
    }
    if (delta.type === 'thinking_delta' && delta.thinking && tab._stream.thinkEl) {
      tab._stream.thinkBuf += delta.thinking;
      // Throttle: assigning the whole growing buffer per token is O(n²) over
      // a long thinking block
      if (!tab._stream.thinkTimer) {
        tab._stream.thinkTimer = setTimeout(() => {
          tab._stream.thinkTimer = null;
          const contentEl = tab._stream?.thinkContentEl
            || tab._stream?.thinkEl?.querySelector('.msg-thinking-content');
          if (contentEl && tab._stream) contentEl.textContent = tab._stream.thinkBuf;
        }, 100);
      }
    } else if (delta.type === 'text_delta' && delta.text != null) {
      tab._stream.textBuf += delta.text;
      // Lazy-create row + body on first visible text. Keeps empty/whitespace-only
      // text blocks from leaving a blank row next to the avatar.
      if (!tab._stream.bodyEl && tab._stream.textBuf.trim()) {
        if (tab._stream.joined) { tab._stream.el = null; tab._stream.joined = false; tab._joinedMsgId = null; }
        if (!tab._stream.el) {
          const el = document.createElement('div');
          el.className = 'msg msg-assistant';
          const avatar = document.createElement('div');
          avatar.className = 'msg-avatar';
          avatar.innerHTML = CLAUDE_ICON;
          el.appendChild(avatar);
          const wrap = document.createElement('div');
          wrap.className = 'msg-content';
          el.appendChild(wrap);
          $msgs.appendChild(el);
          pruneMessages($msgs);
          tab._stream.el = el;
          if (tab._stream.msgId) { tab.currentMsgId = tab._stream.msgId; tab.currentMsgEl = el; }
        }
        const wrap = tab._stream.el.querySelector('.msg-content');
        const body = document.createElement('div');
        body.className = 'msg-body';
        wrap.appendChild(body);
        tab._stream.bodyEl = body;
      }
      // Throttle markdown rendering to 100ms ticks. Each tick renders
      // incrementally (stable blocks parsed once, only the open tail
      // re-parses — see _renderStreamTick). Hidden tabs skip rendering
      // entirely and catch up on activation via the pendingRender flag.
      // linkifyFilePaths walks the whole subtree; it runs once at block stop.
      if (tab._stream.bodyEl && !tab._stream.mdTimer) {
        tab._stream.mdTimer = setTimeout(() => {
          tab._stream.mdTimer = null;
          if (!tab._stream?.bodyEl) return;
          if (_rootOf(tab) !== activeTab()) { tab._stream.pendingRender = true; return; }
          _renderStreamTick(tab);
          if (tab === activeTab()) scrollEnd();
        }, 100);
      }
    }
    // scrollEnd is handled inside the throttle callback above
    return;
  }

  if (evType === 'content_block_stop') {
    if (!tab._stream) return;
    // Flush pending throttled renders immediately on block stop
    if (tab._stream.thinkTimer) {
      clearTimeout(tab._stream.thinkTimer);
      tab._stream.thinkTimer = null;
      const thinkContentEl = tab._stream.thinkContentEl
        || tab._stream.thinkEl?.querySelector('.msg-thinking-content');
      if (thinkContentEl) thinkContentEl.textContent = tab._stream.thinkBuf;
    }
    _flushStreamRender(tab);
    if (tab._stream.bodyEl && !tab._stream.textBuf.trim()) {
      // Body exists but textBuf has no visible content — drop it so the avatar
      // doesn't sit next to a blank bubble
      tab._stream.bodyEl.remove();
      tab._stream.bodyEl = null;
    }
    tab._stream.blockType = null;
    // If this row has no visible content, drop it (avatar-next-to-blank guard)
    if (tab._stream.el) {
      const removed = _cleanupEmptyAssistantRow(tab._stream.el);
      if (removed) {
        if (tab.currentMsgEl === tab._stream.el) { tab.currentMsgEl = null; tab.currentMsgId = null; }
        tab._stream.el = null;
        tab._stream.thinkEl = null;
      }
    }
    if (tab === activeTab()) scrollEnd();
    return;
  }
}

function renderPostPlanActions(tab, headerText) {
  const $msgs = tab.messagesEl;
  if (!$msgs) return;
  // Remove any existing post-plan cards
  $msgs.querySelectorAll('.post-plan-card').forEach(el => el.remove());

  const el = document.createElement('div');
  el.className = 'msg msg-assistant';
  const avatar = document.createElement('div');
  avatar.className = 'msg-avatar';
  avatar.innerHTML = CLAUDE_ICON;
  el.appendChild(avatar);

  const wrap = document.createElement('div');
  wrap.className = 'msg-content';

  const card = document.createElement('div');
  card.className = 'post-plan-card';

  const hdr = document.createElement('div');
  hdr.className = 'post-plan-header';
  hdr.textContent = headerText || 'PLAN COMPLETE';
  card.appendChild(hdr);

  const actionsRow = document.createElement('div');
  actionsRow.className = 'post-plan-actions';

  const actions = [
    { label: 'Continue with implementation', prompt: 'Continue with the implementation based on the approved plan.', primary: true },
    { label: 'Continue planning', action: 'continue-planning' },
    { label: 'Compact context', action: 'compact' },
    // (A temporary chat keeps no plan file to edit.)
    ...(keepsNothing(tab) ? [] : [{ label: 'Edit plan', action: 'plan' }]),
  ];
  for (const a of actions) {
    const btn = document.createElement('button');
    btn.className = 'post-plan-action ' + (a.primary ? 'pp-primary' : 'pp-secondary');
    btn.textContent = a.label;
    btn.addEventListener('click', () => {
      card.style.opacity = '0.45';
      card.style.pointerEvents = 'none';
      if (a.action === 'continue-planning') {
        tab.showPostPlanActions = false;
        saveTabs();
        return;
      } else if (a.action === 'compact') {
        // Guard: cannot compact while running
        if (tab.running) { appendStatus(tab, 'Cannot compact while Claude is processing.'); card.style.opacity = '1'; card.style.pointerEvents = 'auto'; return; }
        // A Compact is already under way: a second one does nothing.
        if (compactHolds(tab)) { card.style.opacity = '1'; card.style.pointerEvents = 'auto'; return; }
        if (tab.ws?.readyState === WebSocket.OPEN) {
          tab.compacting = true;
          tab._compactSentAt = Date.now();
          if (tab === activeTab()) _setCompactingUI(true);
          _sendControl(tab, { type: 'compact' });
          _compactQueue.watch(tab); // prompts already in the queue wait for it too
          appendStatus(tab, 'Compacting context...');
        } else {
          appendStatus(tab, 'Connection lost — cannot compact. Try refreshing.');
          card.style.opacity = '1'; card.style.pointerEvents = 'auto';
        }
      } else if (a.action === 'plan') {
        // The server-side ExitPlanMode hook authors the plan file and emits
        // plan_file_written before the assistant event, so tab.planFilePath is
        // normally set by the time the user clicks. If not (reconnect, missed
        // event), give the event one frame to arrive then fall back to disk.
        // No DOM-scrape path: the DOM only ever holds rendered prose, never an
        // authoritative plan, and writing prose produces garbage-named files.
        const openPlan = (path) => emit('open-plan-editor', { filePath: path, tabId: tab.id, source: 'claude' });
        const noFile = (reason) => {
          if (reason) console.warn('[claude-panel] Edit plan fallback:', reason);
          if (!card._noFileShown) {
            card._noFileShown = true;
            const $msgs = tab.messagesEl;
            if ($msgs) {
              const row = document.createElement('div');
              row.className = 'msg-status';
              row.style.cssText = 'display: flex; align-items: center; gap: 10px; flex-wrap: wrap;';
              const txt = document.createElement('span');
              txt.textContent = 'Plan text was empty.';
              row.appendChild(txt);
              const btnRetry = document.createElement('button');
              btnRetry.className = 'post-plan-action pp-primary';
              btnRetry.textContent = 'Ask Claude to re-output the plan';
              btnRetry.addEventListener('click', () => {
                if (btnRetry.disabled) return;
                if (!tab.ws || tab.ws.readyState !== WebSocket.OPEN) {
                  appendStatus(tab, 'Connection lost — cannot send. Try refreshing.');
                  return;
                }
                btnRetry.disabled = true; btnRetry.style.opacity = '0.5'; btnRetry.style.pointerEvents = 'none';
                btnBlank.disabled = true; btnBlank.style.opacity = '0.5'; btnBlank.style.pointerEvents = 'none';
                // Re-enter plan mode so Claude has access to ExitPlanMode again.
                // After the first ExitPlanMode call, planMode was toggled off, so a
                // plain re-prompt would be answered as prose with no tool call —
                // which means no plan_file_written event and no Edit-plan path.
                if (!tab.planMode) setPermissionModeUI(tab, 'plan', { announce: false });
                const $input = _panel?.querySelector('#cp-input');
                if ($input) {
                  $input.value = 'The previous plan output was empty. Please re-create the full plan from your prior analysis and call ExitPlanMode with the complete plan text.';
                  send();
                }
              });
              row.appendChild(btnRetry);
              const btnBlank = document.createElement('button');
              btnBlank.className = 'post-plan-action pp-secondary';
              btnBlank.textContent = 'Write plan myself';
              btnBlank.addEventListener('click', () => {
                if (btnBlank.disabled) return;
                btnRetry.disabled = true; btnRetry.style.opacity = '0.5'; btnRetry.style.pointerEvents = 'none';
                btnBlank.disabled = true; btnBlank.style.opacity = '0.5'; btnBlank.style.pointerEvents = 'none';
                fetch('/api/create-plan', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ content: '# Plan\n\n', cwd: tab.project || '' }),
                }).then(r => r.json()).then(result => {
                  if (result?.ok && result.path) {
                    tab.planFilePath = result.path;
                    saveTabs();
                    emit('open-plan-editor', { filePath: result.path, tabId: tab.id, source: 'claude' });
                  } else {
                    appendStatus(tab, 'Could not create blank plan: ' + (result?.error || 'unknown'));
                    btnRetry.disabled = false; btnRetry.style.opacity = '1'; btnRetry.style.pointerEvents = 'auto';
                    btnBlank.disabled = false; btnBlank.style.opacity = '1'; btnBlank.style.pointerEvents = 'auto';
                  }
                }).catch(err => {
                  appendStatus(tab, 'Could not create blank plan: ' + (err?.message || 'request failed'));
                  btnRetry.disabled = false; btnRetry.style.opacity = '1'; btnRetry.style.pointerEvents = 'auto';
                  btnBlank.disabled = false; btnBlank.style.opacity = '1'; btnBlank.style.pointerEvents = 'auto';
                });
              });
              row.appendChild(btnBlank);
              $msgs.appendChild(row);
              if (tab === activeTab()) scrollEnd();
            }
          }
          card.style.opacity = '1'; card.style.pointerEvents = 'auto';
        };
        // Materialize: when no plan file exists on disk, extract any plan-like
        // text from the assistant DOM and POST it to /api/create-plan so we have
        // a real file to open. Mirrors the OCP materialize() pattern. Without
        // this, an empty ExitPlanMode.input.plan permanently blocks the Edit
        // path even though the assistant prose contains a usable plan.
        const materialize = (planText) => {
          let content = String(planText || '').trim();
          if (!content) { noFile('no plan text to materialize'); return; }
          if (!/^#\s+.+$/m.test(content)) content = `# Plan\n\n${content}`;
          fetch('/api/create-plan', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ content, cwd: tab.project || '' }),
          }).then(r => r.json()).then(result => {
            if (result?.ok && result.path) {
              tab.planFilePath = result.path;
              saveTabs();
              openPlan(result.path);
            } else {
              noFile(result?.error || 'create-plan returned non-ok');
            }
          }).catch(err => noFile(err?.message || 'create-plan request failed'));
        };
        const diskFallback = () => {
          fetch('/api/latest-plan').then(r => r.ok ? r.json() : null).then(result => {
            const p = result?.path;
            const mtime = result?.mtime ? new Date(result.mtime).getTime() : 0;
            const startedAt = tab._planModeStartedAt || 0;
            if (p && mtime && mtime >= startedAt) {
              tab.planFilePath = p;
              saveTabs();
              openPlan(p);
            } else {
              const fromDom = extractPlanText(tab);
              if (fromDom && fromDom.length > 40) materialize(fromDom);
              else noFile('latest-plan not fresh and no DOM plan text');
            }
          }).catch(err => {
            const fromDom = extractPlanText(tab);
            if (fromDom && fromDom.length > 40) materialize(fromDom);
            else noFile(err?.message || 'latest-plan request failed');
          });
        };
        if (tab.planFilePath) {
          openPlan(tab.planFilePath);
        } else {
          requestAnimationFrame(() => {
            if (tab.planFilePath) openPlan(tab.planFilePath);
            else diskFallback();
          });
          return;
        }
      } else if (a.prompt) {
        // While the plan's approval is still pending (the plan was edited from
        // the approval card), this button is the answer to that approval, with
        // the edited plan: a message would wait behind the unanswered card.
        if (_approvePendingPlan(tab)) return;
        // Leave plan mode before the implementation prompt: back to the mode
        // the tab was in before it entered plan mode, said to its session at
        // once (the prompt states the same mode).
        _leavePlanUI(tab, { announce: false });
        if (!tab.ws || tab.ws.readyState !== WebSocket.OPEN) {
          appendStatus(tab, 'Connection lost — cannot send. Try refreshing.');
          card.style.opacity = '1'; card.style.pointerEvents = 'auto';
          return;
        }
        // Include full edited plan content if user edited before implementing
        let finalPrompt = a.prompt;
        if (tab._editedPlanContent) {
          finalPrompt = `The user has reviewed and approved this updated plan:\n\n${tab._editedPlanContent}\n\nProceed with implementation.`;
          delete tab._editedPlanContent;
        }
        const $input = _panel?.querySelector('#cp-input');
        if ($input) { $input.value = finalPrompt; send(); }
      }
    });
    actionsRow.appendChild(btn);
  }
  card.appendChild(actionsRow);
  wrap.appendChild(card);
  el.appendChild(wrap);
  $msgs.appendChild(el);
  if (tab === activeTab()) scrollEnd();
}

// Remove whitespace-only msg-body elements and the entire assistant row if its
// msg-content ends up with nothing visible. Happens when a text block opens but
// the model pivots to a tool call after emitting only whitespace — without this
// the avatar sits next to a blank bubble.
function _cleanupEmptyAssistantRow(el) {
  if (!el || !el.isConnected) return false;
  const wrap = el.querySelector('.msg-content');
  if (!wrap) return false;
  wrap.querySelectorAll('.msg-body').forEach(b => {
    const raw = b._rawMd != null ? String(b._rawMd) : '';
    const hasRaw = raw.trim().length > 0;
    const hasRichChild = b.querySelector('img, video, canvas, svg, pre, code, table');
    const hasText = (b.textContent || '').trim().length > 0;
    if (!hasRaw && !hasRichChild && !hasText) b.remove();
  });
  const visible = wrap.querySelector('.msg-body, .msg-thinking, .tool-card, .plan-card, .ask-card, .post-plan-card, .perm-card, .cp-citations, .cp-assistant-error');
  if (!visible) { el.remove(); return true; }
  return false;
}

/**
 * The assistant row a message of tool calls alone continues: the last row of the
 * transcript (the thinking indicator aside), with an avatar, ending on a tool card.
 * Anything after it (a note, a permission or question card, a turn footer, a status
 * line, the user's prompt) ends the run. null when there is none.
 */
function toolRunRowIn($msgs, skip = null, { afterWords = false } = {}) {
  if (!$msgs) return null;
  let prev = $msgs.lastElementChild;
  if (prev && skip && prev === skip) prev = prev.previousElementSibling;
  if (!prev?.classList?.contains('msg-assistant') || prev.dataset.workerQuestionId) return null;
  if (!prev.querySelector(':scope > .msg-avatar')) return null;
  const last = prev.querySelector(':scope > .msg-content')?.lastElementChild;
  if (last?.classList?.contains('tool-card')) return prev;
  // (History: a transcript keeps the words and the calls of one message on two lines.)
  return afterWords && last?.classList?.contains('msg-body') ? prev : null;
}
function toolRunRow(tab) { return toolRunRowIn(tab?.messagesEl, tab?.thinkingEl); }

function renderAssistant(tab, msg) {
  const $msgs = tab.messagesEl;
  if (!$msgs) return;
  const content = msg.content || [];
  const thinks = content.filter(b => b.type === 'thinking');
  const texts = content.filter(b => b.type === 'text');
  const tools = content.filter(b => b.type === 'tool_use');
  // Server-side tool calls and results, citations, redacted thinking.
  const extras = splitAssistantBlocks(content);
  const showThinks = _showsThinking();
  // Suppress thinking display when Think toggle is off (a model that always thinks shows what it thought)
  if (!showThinks) thinks.length = 0;
  if (!texts.length && !tools.length && !thinks.length && !extras.any) return;

  const askTools = tools.filter(t => t.name === 'AskUserQuestion');
  const regularTools = tools.filter(t => t.name !== 'AskUserQuestion');

  // Skip render if only content is AskUserQuestion tools already rendered via control_request
  // — prevents an empty AI avatar appearing below the interactive question card
  const msgId = msg.id || null;
  if (!texts.length && !thinks.length && !regularTools.length && tab.askRenderedViaControl) {
    if (msgId && tab.currentMsgId === msgId && tab.currentMsgEl) {
      tab.currentMsgEl.remove();
      tab.currentMsgId = null;
      tab.currentMsgEl = null;
    }
    return;
  }

  // EnterPlanMode detection: record message boundary so extractPlanText() only
  // searches messages rendered DURING plan mode, not pre-plan preamble.
  // Only for the tab's own session, on its main thread: what an automation run
  // shown here does is the run's (`_runEvent`), and nothing of this tab's plan
  // state is written for it. With a bridge that numbers statements the tab
  // enters plan mode when its session reports it (a call the user denied never
  // does); an older bridge says nothing, so there the call itself does.
  if (tab === _rootOf(tab) && !tab._runEvent && tools.some(t => t.name === 'EnterPlanMode')) {
    if (!hasCapability(tab, 'mode_statements') && sessionEnteredPlan(tab)) _paintMode(tab);
    _planEntered(tab);
    saveTabs();
  }

  // A message whose cards joined the row before it (toolRunRow) and that now carries words or
  // thinking: those go in a row of their own, below; its cards stay where they are.
  let ownRow = false;
  if (msgId && msgId === tab._joinedMsgId && msgId === tab.currentMsgId && tab.currentMsgEl
      && (texts.some(b => (b.text || '').trim()) || thinks.some(b => (b.thinking || '').trim()))) {
    tab.currentMsgEl = null; tab.currentMsgId = null; tab._joinedMsgId = null; ownRow = true;
  }

  // Partial message dedup
  if (msgId && msgId === tab.currentMsgId && tab.currentMsgEl) {
    const wrap = tab.currentMsgEl.querySelector('.msg-content');
    if (wrap) {
      // Update thinking block
      if (thinks.length) {
        const thinkText = thinks.map(b => b.thinking || '').join('\n').trim();
        if (thinkText) {
          let thinkEl = wrap.querySelector('.msg-thinking');
          if (thinkEl) {
            thinkEl.querySelector('.msg-thinking-content').textContent = thinkText;
          } else {
            thinkEl = document.createElement('details');
            thinkEl.className = 'msg-thinking';
            thinkEl.innerHTML = `<summary><span class="msg-thinking-icon">${THINKING_ICON}</span><span class="msg-thinking-label">Thinking</span><span class="msg-thinking-chevron">&#x203A;</span></summary><div class="msg-thinking-content"></div>`;
            thinkEl.querySelector('.msg-thinking-content').textContent = thinkText;
            wrap.insertBefore(thinkEl, wrap.firstChild);
          }
        }
      }
      const existingBody = wrap.querySelector('.msg-body');
      if (texts.length) {
        const rawMd = texts.map(b => b.text).join('\n');
        // Skip whitespace-only text — prevents a blank bubble next to the avatar
        // when the model opens a text block but pivots to a tool call.
        if (rawMd.trim()) {
          const html = md(rawMd);
          if (existingBody) {
            existingBody._rawMd = rawMd;
            existingBody.innerHTML = html;
            linkifyFilePaths(existingBody);
            addCopyButtons(existingBody);
          } else {
            const body = document.createElement('div');
            body.className = 'msg-body';
            body._rawMd = rawMd;
            body.innerHTML = html;
            linkifyFilePaths(body);
            addCopyButtons(body);
            const afterThink = wrap.querySelector('.msg-thinking');
            if (afterThink) afterThink.after(body);
            else wrap.insertBefore(body, wrap.firstChild);
          }
        } else if (existingBody) {
          // Existing body became whitespace-only — drop it
          existingBody.remove();
        }
      }
      const existingToolIds = new Set([...wrap.querySelectorAll('.tool-card, .plan-card')].map(c => c.dataset.toolId));
      for (const t of regularTools) {
        if (!existingToolIds.has(t.id || '')) {
          // (Already shown in another row: the cards of a message split by toolRunRow.)
          const elsewhere = t.id ? $msgs.querySelector(`.tool-card[data-tool-id="${CSS.escape(t.id)}"], .plan-card[data-tool-id="${CSS.escape(t.id)}"]`) : null;
          if (!elsewhere) wrap.appendChild(buildTool(t, tab));
          else if (elsewhere.classList.contains('tool-streaming')) elsewhere.replaceWith(buildTool(t, tab));
        } else {
          // Backfill streaming ghost stubs with the real card now that full input arrived
          const ghost = wrap.querySelector(`.tool-card.tool-streaming[data-tool-id="${CSS.escape(t.id || '')}"]`);
          if (ghost) ghost.replaceWith(buildTool(t, tab));
        }
      }
      const existingAskIds = new Set([...wrap.querySelectorAll('.ask-card')].map(c => c.dataset.toolId));
      for (const t of askTools) {
        if (!existingAskIds.has(t.id || '')) {
          wrap.appendChild(buildAskFromToolUse(tab, t));
        }
      }
      renderAssistantExtras(tab, wrap, extras, { showThinking: showThinks });
    }
    // Ensure post-plan card stays at the bottom of the messages
    const postPlanMsgD = $msgs.querySelector('.post-plan-card')?.closest('.msg');
    if (postPlanMsgD && postPlanMsgD !== $msgs.lastElementChild) {
      $msgs.appendChild(postPlanMsgD);
    }
    // Drop the row if the dedup update left it with nothing visible
    if (_cleanupEmptyAssistantRow(tab.currentMsgEl)) {
      tab.currentMsgEl = null;
      tab.currentMsgId = null;
    }
    if (tab === activeTab()) scrollEnd();
    return;
  }

  // New assistant message. One that is only tool calls, right after a row whose last item is a
  // tool card, is the same stretch of work: its cards join that row (one avatar for the run of
  // calls, the way parallel calls share one), instead of a row per call.
  const shownTools = ownRow ? regularTools.filter(t => !t.id || !$msgs.querySelector(`.tool-card[data-tool-id="${CSS.escape(t.id)}"]`)) : regularTools;
  const joined = !ownRow && !thinks.length && !texts.some(b => (b.text || '').trim()) && !askTools.length && !extras.any && shownTools.length
    ? toolRunRow(tab) : null;
  if (joined) {
    const joinedWrap = joined.querySelector(':scope > .msg-content');
    for (const t of shownTools) joinedWrap.appendChild(buildTool(t, tab));
    if (msgId) { tab.currentMsgId = msgId; tab.currentMsgEl = joined; tab._joinedMsgId = msgId; }
    const postPlanJ = $msgs.querySelector('.post-plan-card')?.closest('.msg');
    if (postPlanJ && postPlanJ !== $msgs.lastElementChild) $msgs.appendChild(postPlanJ);
    if (tab.thinkingEl && tab.thinkingEl.parentNode === $msgs && tab.thinkingEl !== $msgs.lastElementChild) $msgs.appendChild(tab.thinkingEl);
    if (tab === activeTab()) scrollEnd();
    scheduleSessionSnapshotSave(tab);
    return;
  }
  const el = document.createElement('div');
  el.className = 'msg msg-assistant';
  const avatar = document.createElement('div');
  avatar.className = 'msg-avatar';
  avatar.innerHTML = CLAUDE_ICON;
  el.appendChild(avatar);
  const wrap = document.createElement('div');
  wrap.className = 'msg-content';
  if (thinks.length) {
    const thinkText = thinks.map(b => b.thinking || '').join('\n').trim();
    if (thinkText) {
      const thinkEl = document.createElement('details');
      thinkEl.className = 'msg-thinking';
      thinkEl.innerHTML = `<summary><span class="msg-thinking-icon">${THINKING_ICON}</span><span class="msg-thinking-label">Thinking</span><span class="msg-thinking-chevron">&#x203A;</span></summary><div class="msg-thinking-content"></div>`;
      thinkEl.querySelector('.msg-thinking-content').textContent = thinkText;
      wrap.appendChild(thinkEl);
    }
  }
  if (texts.length) {
    const rawMd = texts.map(b => b.text).join('\n');
    // Skip whitespace-only text — prevents a blank bubble next to the avatar.
    if (rawMd.trim()) {
      const body = document.createElement('div');
      body.className = 'msg-body';
      body._rawMd = rawMd;
      body.innerHTML = md(rawMd);
      linkifyFilePaths(body);
      addCopyButtons(body);
      wrap.appendChild(body);
    }
  }
  for (const t of shownTools) wrap.appendChild(buildTool(t, tab));
  for (const t of askTools) wrap.appendChild(buildAskFromToolUse(tab, t));
  el.appendChild(wrap);
  $msgs.appendChild(el);
  // After the row is in the transcript: a server tool's result looks its card up there.
  renderAssistantExtras(tab, wrap, extras, { showThinking: showThinks });
  pruneMessages($msgs);

  // Drop the row if it ended up with nothing visible (all text blocks were whitespace
  // and no tools/thinking content was produced)
  if (_cleanupEmptyAssistantRow(el)) {
    if (msgId) { tab.currentMsgId = null; tab.currentMsgEl = null; }
    return;
  }

  if (msgId) { tab.currentMsgId = msgId; tab.currentMsgEl = el; }

  // Ensure post-plan card stays at the bottom of the messages
  const postPlanMsg = $msgs.querySelector('.post-plan-card')?.closest('.msg');
  if (postPlanMsg && postPlanMsg !== $msgs.lastElementChild) {
    $msgs.appendChild(postPlanMsg);
  }
  if (tab === activeTab()) scrollEnd();
  scheduleSessionSnapshotSave(tab);
}

/** Build an interactive AskUserQuestion card from a tool_use block */
function buildAskFromToolUse(tab, block) {
  // A task worker’s broker owns the interactive card, even if this tool event arrives first.
  if (tab.automationRunId) { const placeholder = document.createElement('div'); placeholder.hidden = true; return placeholder; }
  const input = block.input || {};
  const toolUseId = block.id || '';
  tab.pendingAskToolUseId = toolUseId;

  // If renderAskUserQuestion already rendered this ask via control_request, return hidden placeholder
  if (tab.askRenderedViaControl) {
    const placeholder = document.createElement('div');
    placeholder.className = 'ask-card';
    placeholder.dataset.toolId = toolUseId;
    placeholder.style.display = 'none';
    return placeholder;
  }

  // Normalize: accept questions array, single question object, or flat input
  const questions = Array.isArray(input.questions) ? input.questions
    : (input.question || input.text || input.options) ? [input]
    : [input];
  const allQuestions = input.questions || questions;
  const container = document.createElement('div');
  container.className = 'ask-card';
  container.dataset.toolId = toolUseId;

  // SynaBun-branded card — detect by question/header text or known menu options
  if (_isSynaBunAsk(questions)) {
    container.classList.add('synabun-ask');
    const bgLogo = document.createElement('div');
    bgLogo.className = 'synabun-ask-bg-logo';
    bgLogo.innerHTML = '<img src="logoHD.png" alt="">';
    container.appendChild(bgLogo);
  }

  // Batched answer collection
  const pendingAnswers = {};
  const totalQuestions = questions.length;
  const submitBar = document.createElement('div');
  submitBar.className = 'ask-submit-bar';
  const submitBtn = document.createElement('button');
  submitBtn.className = 'ask-submit';
  submitBtn.disabled = true;
  submitBtn.textContent = `Submit (0/${totalQuestions})`;
  submitBar.appendChild(submitBtn);

  function updateSubmitState() {
    const answered = Object.keys(pendingAnswers).length;
    submitBtn.textContent = `Submit (${answered}/${totalQuestions})`;
    submitBtn.disabled = answered < totalQuestions;
  }

  let qIndex = -1;
  for (const q of questions) {
    qIndex++;
    const questionText = q.question || q.text || q.header || '';
    const isMultiSelect = q.multiSelect === true;

    if (q.header) {
      const hdr = document.createElement('div');
      hdr.className = 'ask-header';
      hdr.textContent = q.header;
      container.appendChild(hdr);
    }
    if (questionText && questionText !== q.header) {
      const qEl = document.createElement('div');
      qEl.className = 'ask-question';
      qEl.textContent = questionText;
      container.appendChild(qEl);
    }

    if (isMultiSelect) {
      const hint = document.createElement('div');
      hint.className = 'ask-multi-hint';
      hint.textContent = 'Select all that apply';
      container.appendChild(hint);
    }

    if (q.options?.length) {
      const opts = document.createElement('div');
      opts.className = 'ask-options';
      if (isMultiSelect) opts.classList.add('multi');
      // Detect changelog ask — has both "Save as-is" and "Edit first" options
      const optLabels = q.options.map(o => typeof o === 'string' ? o : (o.label || o.value || ''));
      const isChangelogAsk = optLabels.some(l => /save as.is/i.test(l)) && optLabels.some(l => /edit first/i.test(l));
      for (const opt of q.options) {
        const optLabel = typeof opt === 'string' ? opt : (opt.label || opt.value || String(opt));
        const optDesc = typeof opt === 'string' ? '' : (opt.description || '');
        const btn = document.createElement('button');
        btn.className = 'ask-option';
        const optWrap = document.createElement('span');
        optWrap.className = 'ask-option-wrap';
        const lbl = document.createElement('span');
        lbl.className = 'ask-option-label';
        lbl.textContent = optLabel;
        optWrap.appendChild(lbl);
        if (optDesc) {
          const desc = document.createElement('span');
          desc.className = 'ask-option-desc';
          desc.textContent = optDesc;
          optWrap.appendChild(desc);
        }
        btn.appendChild(optWrap);
        btn.addEventListener('click', () => {
          // Changelog "Edit first" — bypass batch, trigger editor directly
          if (isChangelogAsk && /edit first/i.test(optLabel)) {
            // (A temporary chat writes no draft file.)
            if (keepsNothing(tab)) { appendStatus(tab, temporaryBlocks(tab, 'plan-file')); return; }
            opts.querySelectorAll('.ask-option').forEach(b => { b.disabled = true; });
            btn.classList.add('selected');
            tab._changelogAsk = { questions: allQuestions, questionText };
            const changelogText = extractPlanText(tab);
            if (!changelogText) {
              appendStatus(tab, 'No changelog content found to edit.');
              opts.querySelectorAll('.ask-option').forEach(b => { b.disabled = false; });
              btn.classList.remove('selected');
              return;
            }
            fetch('/api/create-plan', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ content: changelogText }),
            }).then(r => r.json()).then(result => {
              if (result.ok) {
                emit('open-changelog-editor', { filePath: result.path, tabId: tab.id });
              } else {
                appendStatus(tab, 'Failed to create changelog draft.');
                opts.querySelectorAll('.ask-option').forEach(b => { b.disabled = false; });
                btn.classList.remove('selected');
              }
            }).catch(() => {
              appendStatus(tab, 'Failed to create changelog draft.');
              opts.querySelectorAll('.ask-option').forEach(b => { b.disabled = false; });
              btn.classList.remove('selected');
            });
            return;
          }
          // Batched selection — toggle freely, don't send yet
          // Clicking an option clears any custom typed answer on this question
          const qInput = container.querySelector(`.ask-text-input[data-qidx="${qIndex}"]`);
          if (qInput) qInput.value = '';
          if (isMultiSelect) {
            btn.classList.toggle('selected');
            const selected = [];
            opts.querySelectorAll('.ask-option.selected').forEach(b => {
              selected.push(b.querySelector('.ask-option-label').textContent);
            });
            if (selected.length > 0) pendingAnswers[questionText] = selected.join(', ');
            else delete pendingAnswers[questionText];
          } else {
            opts.querySelectorAll('.ask-option').forEach(b => b.classList.remove('selected'));
            btn.classList.add('selected');
            pendingAnswers[questionText] = optLabel;
          }
          updateSubmitState();
        });
        opts.appendChild(btn);
      }
      opts.dataset.qidx = String(qIndex);
      container.appendChild(opts);
    }
    // Text input — always present. When options also exist, acts as "write your own" override.
    const hasOptions = !!q.options?.length;
    if (hasOptions) {
      const divider = document.createElement('div');
      divider.className = 'ask-or-type';
      divider.textContent = 'Or type your own answer';
      container.appendChild(divider);
    }
    const textInput = document.createElement('input');
    textInput.type = 'text';
    textInput.className = 'ask-text-input';
    textInput.placeholder = hasOptions ? 'Custom answer\u2026' : 'Type your answer...';
    textInput.dataset.qidx = String(qIndex);
    textInput.addEventListener('input', () => {
      const value = textInput.value.trim();
      const optsEl = container.querySelector(`.ask-options[data-qidx="${qIndex}"]`);
      if (value) {
        if (optsEl) optsEl.querySelectorAll('.ask-option.selected').forEach(b => b.classList.remove('selected'));
        pendingAnswers[questionText] = value;
      } else {
        const selectedLbl = optsEl?.querySelector('.ask-option.selected .ask-option-label');
        if (selectedLbl) pendingAnswers[questionText] = selectedLbl.textContent;
        else delete pendingAnswers[questionText];
      }
      updateSubmitState();
    });
    container.appendChild(textInput);
    // Option previews and a note for this question (same as the control-request card).
    try { decorateAskCard(container, q, { notes: hasCapability(tab, 'ask_annotations'), optionsEl: container.querySelector(`.ask-options[data-qidx="${qIndex}"]`) || textInput }); } catch {}
  }

  // Submit button — sends all answers as a batch
  submitBtn.addEventListener('click', () => {
    // An answer is shown as given only once it can be sent: until then the card stays as it is.
    if (!tab.automationRunId && tab.ws?.readyState !== WebSocket.OPEN) { appendStatus(tab, ASK_ANSWER_UNSENT); return; }
    container.querySelectorAll('.ask-option').forEach(b => { b.disabled = true; });
    container.querySelectorAll('.ask-text-input, .ask-notes').forEach(i => { i.disabled = true; });
    submitBtn.disabled = true;
    submitBtn.textContent = 'Submitted';
    const annotations = askAnnotations(container, pendingAnswers);
    markAskAnswered(container, pendingAnswers);
    sendAskAnswer(tab, allQuestions, pendingAnswers, annotations);
  });
  container.appendChild(submitBar);

  hideThinking(tab);
  setRunning(tab, false);
  return container;
}

// Returns whether the answer left: false while the tab's socket is closed.
function sendAskAnswer(tab, questions, answers, annotations = null) {
  if (tab.automationRunId) {
    const requestId = tab.pendingAskRequestId;
    if (!tab._workerQuestions?.has(requestId)) return false;
    answerWorkerQuestion(tab.automationRunId, requestId, { decision: 'answer', answers }).catch((error) => {
      appendStatus(tab, error.message);
      // Keep the native card retryable after a delivery failure.
      if (tab._workerQuestions?.has(requestId)) {
        const card = tab.messagesEl?.querySelector(`[data-worker-question-id="${CSS.escape(requestId)}"]`);
        card?.querySelectorAll('button, input, textarea').forEach((el) => { el.disabled = false; });
        const submit = card?.querySelector('.ask-submit');
        if (submit) submit.textContent = t('common.retry');
      }
    });
    return true;
  }
  if (!tab.ws || tab.ws.readyState !== WebSocket.OPEN) return false;

  const requestId = tab.pendingAskRequestId;
  const answerText = Object.values(answers).join(', ');
  console.log('[claude-panel] sendAskAnswer request_id:', requestId, 'answer:', answerText);

  if (requestId) {
    // Control mode — send control_response with request_id at top level
    tab.ws.send(JSON.stringify({
      type: 'control_response',
      request_id: requestId,
      response: { behavior: 'allow', updatedInput: annotations ? { questions, answers, annotations } : { questions, answers } },
    }));
  } else {
    // No request_id yet — buffer the answer for when control_request arrives.
    // In --print mode, AskUserQuestion appears as a permission_denial in the result event.
    // The server sends a control_request shortly after. Buffer and flush on arrival.
    console.log('[claude-panel] Buffering ask answer (control_request pending):', answerText);
    tab.pendingAskBufferedAnswer = { questions, answers };
    // Fallback: if control_request doesn't arrive within 3s, send as follow-up query
    setTimeout(() => {
      if (!tab.pendingAskBufferedAnswer) return; // already flushed
      console.log('[claude-panel] Fallback: control_request not received, sending as query');
      const buffered = tab.pendingAskBufferedAnswer;
      tab.pendingAskBufferedAnswer = null;
      const fallbackText = Object.values(buffered.answers).join(', ');
      const $project = _panel?.querySelector('#cp-project');
      const fallbackMsg = {
        type: 'query',
        prompt: `The user answered your question: "${fallbackText}"\nContinue based on their selection.`,
        sessionId: tab.sessionId || undefined,
        model: _getModelId() || undefined,
        cwd: ddGetValue($project) || undefined,
        effort: _getEffort() || undefined,
        windowId: _windowId,
      };
      _applySessionOptions(tab, fallbackMsg);
      tab.ws.send(JSON.stringify(fallbackMsg));
    }, 3000);
  }

  tab.pendingAskRequestId = null;
  tab.pendingAskToolUseId = null;
  tab.pendingAskBufferedAnswer = null;
  updatePillRunning(tab); // answered: the pill no longer needs you
  // Flush BEFORE clearing askRenderedViaControl — buffered assistant events
  // must see the flag so buildAskFromToolUse returns a hidden placeholder
  // instead of rendering a duplicate card.
  if (!tab._activePerm) _flushMsgBuffer(tab);
  tab.askRenderedViaControl = false;
  showThinking(tab);
  setRunning(tab, true);
  return true;
}

function isPlanFile(filePath) {
  return filePath && (/[/\\]data[/\\]plans[/\\]/.test(filePath) || /[/\\]\.claude[/\\]plans[/\\]/.test(filePath) || /(?:^|[/\\])PLAN\.md$/.test(filePath));
}

/** Extract plan text from assistant messages rendered DURING plan mode.
 *  Uses _planModeStartMsgIndex as a lower bound so pre-plan preamble is never captured. */
function extractPlanText(tab) {
  if (!tab.messagesEl) return '';
  const msgs = tab.messagesEl.querySelectorAll('.msg.msg-assistant');
  const startIdx = tab._planModeStartMsgIndex || 0;
  for (let i = msgs.length - 1; i >= startIdx; i--) {
    const body = msgs[i].querySelector('.msg-body, .plan-body');
    if (!body) continue;
    const text = (body._rawMd || body.innerText)?.trim();
    if (text && text.length > 100) return text;
  }
  return '';
}

function extractPlanTextFromMessage(msg) {
  if (!msg || !Array.isArray(msg.content)) return '';
  const exitTool = msg.content.find(b => b && b.type === 'tool_use' && b.name === 'ExitPlanMode');
  const planInput = (exitTool?.input?.plan || '').trim();
  if (planInput) return planInput;
  const texts = msg.content.filter(b => b && b.type === 'text');
  const joined = texts.map(b => b.text || '').join('\n').trim();
  if (joined && joined.length > 100) return joined;
  return '';
}

function buildPlanCard(block) {
  const i = block.input || {};
  const card = document.createElement('details');
  card.className = 'plan-card';
  card.dataset.toolId = block.id || '';
  card.open = true;
  // The file name is the model's: planCardSummaryHtml() escapes it (cp/cp-tool-cards.js).
  card.innerHTML = planCardSummaryHtml(i.file_path);
  const body = document.createElement('div');
  body.className = 'plan-body msg-body';
  body.innerHTML = md(i.content || '');
  linkifyFilePaths(body);
  addCopyButtons(body);
  card.appendChild(body);
  return card;
}

// ── SynaBun branded tool card builder ──
function formatSynaBunInput(input) {
  const pairs = [];
  for (const [key, val] of Object.entries(input)) {
    const label = key.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
    let valueHtml;
    if (typeof val === 'string') {
      valueHtml = esc(val.length > 200 ? val.slice(0, 200) + '\u2026' : val);
    } else if (Array.isArray(val)) {
      valueHtml = val.map(v => `<span class="synabun-tag">${esc(String(v))}</span>`).join(' ');
    } else if (typeof val === 'number' || typeof val === 'boolean') {
      valueHtml = `<span class="synabun-value">${esc(val)}</span>`;
    } else {
      valueHtml = esc(JSON.stringify(val));
    }
    pairs.push(`<div class="synabun-kv"><span class="synabun-kv-key">${esc(label)}</span> ${valueHtml}</div>`);
  }
  return pairs.join('');
}

function buildSynaBunTool(block) {
  const meta = getSynaBunMeta(block.name);
  if (!meta) return null;
  const card = document.createElement('div');
  card.className = 'tool-card synabun-card';
  card.dataset.toolId = block.id || '';
  card.dataset.toolName = block.name;

  const hdr = document.createElement('div');
  hdr.className = 'tool-hdr synabun-hdr';
  const icon = document.createElement('span'); icon.className = 'tool-icon synabun-icon';
  icon.innerHTML = SYNABUN_LOGO_ICON;
  const name = document.createElement('span'); name.className = 'tool-name synabun-name';
  name.textContent = meta.label;
  const detail = document.createElement('span'); detail.className = 'tool-detail';
  detail.textContent = meta.detailFn ? meta.detailFn(block.input || {}) : '';
  const chevron = document.createElement('span'); chevron.className = 'tool-chevron'; chevron.innerHTML = '&#x203A;';
  hdr.append(icon, name, detail, chevron);
  // Toggle handled by _onMessagesClick (delegation)

  const body = document.createElement('div'); body.className = 'tool-body';
  if (block.input && Object.keys(block.input).length) {
    const lbl = document.createElement('div'); lbl.className = 'tool-section-label synabun-section-label'; lbl.textContent = 'INPUT';
    const sec = document.createElement('div'); sec.className = 'tool-section synabun-input';
    sec.innerHTML = formatSynaBunInput(block.input);
    body.append(lbl, sec);
  }
  const rLbl = document.createElement('div'); rLbl.className = 'tool-section-label tool-result-label synabun-section-label'; rLbl.textContent = 'RESULT'; rLbl.hidden = true;
  const rSec = document.createElement('div'); rSec.className = 'tool-section tool-result-content synabun-result'; rSec.hidden = true;
  body.append(rLbl, rSec);
  card.append(hdr, body);
  return card;
}

// ── SynaBun result formatters ──
function extractSBResultText(ev) {
  if (Array.isArray(ev.content)) return ev.content.filter(b => b.type !== 'image').map(b => b.text || b.data || '').join('\n');
  if (typeof ev.content === 'string') return ev.content;
  return '';
}

function formatRecallResult(text) {
  const container = document.createElement('div');
  container.className = 'synabun-recall-results';
  // Header line
  const headerMatch = text.match(/^(Found .+?):\s*\n/);
  if (headerMatch) {
    const h = document.createElement('div'); h.className = 'synabun-recall-header';
    h.textContent = headerMatch[1]; container.appendChild(h);
  }
  // Parse memory entries: N. [UUID] (SCORE% match, importance: IMP, AGE)
  const entryRegex = /(\d+)\.\s+\[([^\]]+)\]\s+\((\d+)%\s*match,\s*importance:\s*(\d+),\s*([^)]+)\)\n\s+([^\n]+)\n([\s\S]*?)(?=\n\n\d+\.\s+\[|--- Session Context ---|$)/g;
  let m;
  while ((m = entryRegex.exec(text)) !== null) {
    const [, , id, score, imp, age, catLine, rest] = m;
    const lines = rest.trim().split('\n').map(l => l.trim());
    let content = '', files = '', tags = '';
    // catLine may contain tags like [tag1, tag2]
    const tagMatch = catLine.match(/\[([^\]]+)\]\s*$/);
    const catClean = tagMatch ? catLine.slice(0, tagMatch.index).trim() : catLine;
    if (tagMatch) tags = tagMatch[1];
    // Separate content lines from Files: lines
    const contentLines = [], fileLines = [];
    for (const l of lines) {
      if (l.startsWith('Files:')) fileLines.push(l.slice(6).trim());
      else contentLines.push(l);
    }
    content = contentLines.join('\n');
    files = fileLines.join(', ');

    const card = document.createElement('div'); card.className = 'synabun-memory-card';
    let html = `<div class="synabun-mem-header">
      <span class="synabun-mem-score">${esc(score)}%</span>
      <span class="synabun-mem-imp">imp:${esc(imp)}</span>
      <span class="synabun-mem-cat">${esc(catClean)}</span>
      <span class="synabun-mem-age">${esc(age)}</span>
    </div>`;
    if (tags) {
      html += '<div class="synabun-mem-tags">' + tags.split(',').map(t => `<span class="synabun-tag">${esc(t.trim())}</span>`).join('') + '</div>';
    }
    if (content) html += `<div class="synabun-mem-content">${esc(content)}</div>`;
    if (files) html += `<div class="synabun-mem-files">Files: ${esc(files)}</div>`;
    html += `<div class="synabun-mem-id">${esc(id.slice(0, 8))}</div>`;
    card.innerHTML = html;
    container.appendChild(card);
  }
  // Session context section
  const sessIdx = text.indexOf('--- Session Context ---');
  if (sessIdx !== -1) {
    const sessText = text.slice(sessIdx);
    const sessRegex = /SESSION:\s+\[([^\]]+)\]\s+\((\d+)%\s*match,\s*([^)]+)\)\n([\s\S]*?)(?=\n\nSESSION:|$)/g;
    let sm;
    while ((sm = sessRegex.exec(sessText)) !== null) {
      const [, sid, sscore, sinfo, sbody] = sm;
      const sc = document.createElement('div'); sc.className = 'synabun-memory-card';
      sc.style.borderColor = 'rgba(100,160,255,0.12)';
      sc.innerHTML = `<div class="synabun-mem-header">
        <span class="synabun-mem-score" style="background:rgba(100,160,255,0.12);color:rgba(130,180,255,0.9)">${esc(sscore)}%</span>
        <span class="synabun-mem-cat">Session</span>
        <span class="synabun-mem-age">${esc(sinfo)}</span>
      </div><div class="synabun-mem-content">${esc(sbody.trim())}</div>
      <div class="synabun-mem-id">${esc(sid.slice(0, 8))}</div>`;
      container.appendChild(sc);
    }
  }
  // Fallback if no entries parsed
  if (container.children.length <= (headerMatch ? 1 : 0)) {
    const pre = document.createElement('pre'); pre.className = 'synabun-result-pre';
    pre.textContent = text.slice(0, 2000); container.appendChild(pre);
  }
  return container;
}

function formatRememberResult(text) {
  const container = document.createElement('div'); container.className = 'synabun-confirmation';
  const icon = document.createElement('div'); icon.className = 'synabun-confirm-icon';
  icon.innerHTML = ICON_CHECK;
  const body = document.createElement('div'); body.className = 'synabun-confirm-body';
  // Parse: Remembered [UUID] (cat/proj, importance: N): "content..."
  const m = text.match(/Remembered\s+\[([^\]]+)\]\s+\(([^)]+)\):\s*"?(.+?)"?\s*$/s);
  if (m) {
    body.innerHTML = `<div class="synabun-confirm-action">Remembered</div>
      <div style="margin-bottom:2px">${esc(m[3].slice(0, 150))}</div>
      <div style="font-size:9px;color:var(--t-faint)">${esc(m[2])} \u00B7 ${esc(m[1].slice(0, 8))}</div>`;
  } else {
    body.innerHTML = `<div class="synabun-confirm-action">Remembered</div><div>${esc(text.slice(0, 300))}</div>`;
  }
  container.append(icon, body);
  return container;
}

function formatMemoriesResult(text) {
  const container = document.createElement('div'); container.className = 'synabun-recall-results';
  // Check if it's stats output
  if (text.includes('Memory Statistics:')) {
    const pre = document.createElement('pre'); pre.className = 'synabun-result-pre';
    pre.textContent = text.slice(0, 2000); container.appendChild(pre);
    return container;
  }
  // Header
  const headerMatch = text.match(/^(.+?)\s*\((\d+)\):\s*\n/);
  if (headerMatch) {
    const h = document.createElement('div'); h.className = 'synabun-recall-header';
    h.textContent = `${headerMatch[1]} (${headerMatch[2]})`; container.appendChild(h);
  }
  // Parse: N. [UUID] CATEGORY | PROJECT | imp:IMP | AGE [TAGS]
  const entryRegex = /(\d+)\.\s+\[([^\]]+)\]\s+(.+?)(?:\s+\[([^\]]+)\])?\n\s+([\s\S]*?)(?=\n\n\d+\.\s+\[|$)/g;
  let m;
  while ((m = entryRegex.exec(text)) !== null) {
    const [, , id, meta, tags, content] = m;
    const card = document.createElement('div'); card.className = 'synabun-memory-card';
    let html = `<div class="synabun-mem-header"><span class="synabun-mem-cat">${esc(meta.trim())}</span></div>`;
    if (tags) html += '<div class="synabun-mem-tags">' + tags.split(',').map(t => `<span class="synabun-tag">${esc(t.trim())}</span>`).join('') + '</div>';
    html += `<div class="synabun-mem-content">${esc(content.trim())}</div>`;
    html += `<div class="synabun-mem-id">${esc(id.slice(0, 8))}</div>`;
    card.innerHTML = html; container.appendChild(card);
  }
  if (container.children.length <= (headerMatch ? 1 : 0)) {
    const pre = document.createElement('pre'); pre.className = 'synabun-result-pre';
    pre.textContent = text.slice(0, 2000); container.appendChild(pre);
  }
  return container;
}

function formatSBConfirmation(text, action) {
  const container = document.createElement('div'); container.className = 'synabun-confirmation';
  const icon = document.createElement('div'); icon.className = 'synabun-confirm-icon';
  icon.innerHTML = action === 'Forgot' ? ICON_X : ICON_CHECK;
  const body = document.createElement('div'); body.className = 'synabun-confirm-body';
  body.innerHTML = `<div class="synabun-confirm-action">${esc(action)}</div><div>${esc(text.slice(0, 400))}</div>`;
  container.append(icon, body);
  return container;
}

function updateSynaBunResult(card, ev) {
  const rLbl = card.querySelector('.tool-result-label');
  const rSec = card.querySelector('.tool-result-content');
  if (!rSec) return;
  rSec.innerHTML = '';

  const toolName = card.dataset.toolName || '';
  const key = synaBunToolKey(toolName);
  const rawText = extractSBResultText(ev);

  // Check for images first (browser screenshots)
  if (Array.isArray(ev.content)) {
    for (const b of ev.content) {
      if (b.type === 'image') {
        const data = b.source?.data || b.data || '';
        const mime = b.source?.media_type || b.media_type || 'image/png';
        if (data) { const img = document.createElement('img'); img.src = `data:${mime};base64,${data}`; img.style.cssText = 'max-width:100%;border-radius:4px;'; rSec.appendChild(img); }
      }
    }
  }

  if (key === 'recall') {
    rSec.appendChild(formatRecallResult(rawText));
  } else if (key === 'remember') {
    rSec.appendChild(formatRememberResult(rawText));
  } else if (key === 'memories') {
    rSec.appendChild(formatMemoriesResult(rawText));
  } else if (key === 'reflect') {
    rSec.appendChild(formatSBConfirmation(rawText, 'Updated'));
  } else if (key === 'forget') {
    rSec.appendChild(formatSBConfirmation(rawText, 'Forgot'));
  } else if (key === 'restore') {
    rSec.appendChild(formatSBConfirmation(rawText, 'Restored'));
  } else if (key === 'category') {
    rSec.appendChild(formatSBConfirmation(rawText, rawText.startsWith('Deleted') ? 'Deleted' : rawText.startsWith('Created') ? 'Created' : rawText.startsWith('Updated') ? 'Updated' : 'Categories'));
  } else if (key === 'sync') {
    rSec.appendChild(formatSBConfirmation(rawText, 'Synced'));
  } else {
    // Default: formatted pre
    const pre = document.createElement('pre'); pre.className = 'synabun-result-pre';
    pre.textContent = rawText.slice(0, 2000); rSec.appendChild(pre);
  }

  rLbl.hidden = false; rSec.hidden = false;
  card.classList.add(ev.is_error ? 'tool-error' : 'tool-ok');
}

// Every tool card: built by _buildToolCard, then given its call details
// (header detail, chips, readable input) and its input kept for the result.
function buildTool(block, tab) {
  const card = _buildToolCard(block, tab);
  try { decorateToolCard(card, block); } catch (e) { console.warn('[claude-panel] tool card details failed:', e); }
  return card;
}

function _buildToolCard(block, tab) {
  // NOTE: `tab` may be an agent SCOPE (Object.create(tab) with its own feed) —
  // tab-level reads fall through the prototype chain; _agentScope marks it.
  const isAgentScope = !!tab?._agentScope;

  // TodoWrite: update the sticky todo widget and keep the tool card.
  // Subagent todos never touch the dock — they update the agent card badge.
  if (block.name === 'TodoWrite' && tab) {
    try {
      const todos = block.input?.todos;
      // An empty list is a real update: the model cleared its todos.
      if (Array.isArray(todos)) {
        if (isAgentScope) {
          updateAgentTodoBadge(tab, todos);
        } else {
          tab.todos = todos.map(t => ({ content: t.content || '', activeForm: t.activeForm || '', status: t.status || 'pending' }));
          if (typeof tab.todosVisible !== 'boolean') tab.todosVisible = false;
          renderTodoWidget(tab);
          scheduleSessionSnapshotSave(tab);
        }
      }
    } catch {}
  }
  // Fire synthetic hook events for the activity strip (PreToolUse + specialized)
  if (tab) {
    recordHookEvent(tab, 'PreToolUse', block.name || '');
    if (block.name === 'Agent' || block.name === 'Task') recordHookEvent(tab, 'SubagentStart', block.input?.subagent_type || block.input?.description || '');
    else if (['Edit', 'Write', 'NotebookEdit'].includes(block.name)) recordHookEvent(tab, 'FileChanged', (block.input?.file_path || '').split(/[/\\]/).pop() || '');
    // Statusline activity verb (root) / collapsed activity line (agent cards).
    // Not while a transcript is being replayed: nothing is running.
    if (!tab._replaying) try {
      const verb = cpActivityVerb(block.name, block.input);
      if (isAgentScope) noteAgentActivity(tab, verb);
      else if (verb) setActivity(tab, verb);
    } catch {}
  }
  // Plan files get a special rendered card — track path on tab for editor access
  if (block.name === 'Write' && isPlanFile(block.input?.file_path)) {
    if (tab && !tab._runEvent) tab.planFilePath = block.input.file_path; // (an automation run's plan file is the run's)
    return buildPlanCard(block);
  }
  // ── Rich cards ──
  // Subagents: nested live-feed card (messages route into it via parent_tool_use_id).
  if ((block.name === 'Task' || block.name === 'Agent') && tab?.agents) {
    return buildAgentCard(block, tab);
  }
  // File edits: unified diff card
  if (['Edit', 'MultiEdit', 'NotebookEdit'].includes(block.name) || (block.name === 'Write' && !isPlanFile(block.input?.file_path))) {
    try { return buildDiffCard(block, tab); } catch (e) { console.warn('[claude-panel] diff card failed:', e); }
  }
  // Bash: command card with output area, exit pill, background registry
  if (block.name === 'Bash' && tab) {
    try { return buildBashCard(block, tab); } catch (e) { console.warn('[claude-panel] bash card failed:', e); }
  }
  // Background task monitors: route to the originating bash card, then render generic
  if (['BashOutput', 'KillShell', 'TaskStop'].includes(block.name) && tab) {
    try { handleBgToolUse(block, tab); } catch {}
  }
  // SynaBun MCP tools get branded cards
  if (isSynaBunTool(block.name)) {
    const synCard = buildSynaBunTool(block);
    if (synCard) return synCard;
  }

  const card = document.createElement('div');
  card.className = 'tool-card';
  card.dataset.toolId = block.id || '';
  card.dataset.toolName = block.name;
  const hdr = document.createElement('div');
  hdr.className = 'tool-hdr';
  const icon = document.createElement('span'); icon.className = 'tool-icon';
  icon.innerHTML = toolIconSvg(block.name);
  const name = document.createElement('span'); name.className = 'tool-name'; name.textContent = block.name;
  const detail = document.createElement('span'); detail.className = 'tool-detail';
  const i = block.input || {};
  if (['Read','Edit','Write'].includes(block.name)) detail.textContent = (i.file_path || '').split(/[/\\]/).pop() || '';
  else if (block.name === 'Bash') detail.textContent = (i.command || '').slice(0, 40);
  else if (block.name === 'Glob' || block.name === 'Grep') detail.textContent = i.pattern || '';
  const chevron = document.createElement('span'); chevron.className = 'tool-chevron'; chevron.innerHTML = '&#x203A;';
  hdr.append(icon, name, detail, chevron);
  // Toggle handled by _onMessagesClick (delegation)

  const body = document.createElement('div'); body.className = 'tool-body';
  if (block.input && Object.keys(block.input).length) {
    const lbl = document.createElement('div'); lbl.className = 'tool-section-label'; lbl.textContent = 'INPUT';
    const sec = document.createElement('pre'); sec.className = 'tool-section'; sec.textContent = JSON.stringify(block.input, null, 2);
    body.append(lbl, sec);
  }
  const rLbl = document.createElement('div'); rLbl.className = 'tool-section-label tool-result-label'; rLbl.textContent = 'RESULT'; rLbl.hidden = true;
  const rSec = document.createElement('div'); rSec.className = 'tool-section tool-result-content'; rSec.hidden = true;
  body.append(rLbl, rSec);
  card.append(hdr, body);
  return card;
}

function updateToolResult(tab, ev) {
  const $msgs = tab.messagesEl;
  if (!$msgs) return;
  // Background task output (BashOutput results) routes back to the origin card
  try { handleBgToolResult(ev, tab); } catch {}
  // During a replay the cards it built are indexed by id (no selector scan of the transcript per result).
  const indexed = $msgs._replayCards instanceof Map ? $msgs._replayCards.get(String(ev.tool_use_id)) : null;
  let card = indexed?.matches?.('.tool-card, .plan-card') ? indexed : null;
  if (!card) {
    const escapedId = CSS.escape(ev.tool_use_id);
    card = $msgs.querySelector(`.tool-card[data-tool-id="${escapedId}"]`) || $msgs.querySelector(`.plan-card[data-tool-id="${escapedId}"]`);
  }
  // A live result for a card the tail-first replay has not built yet: applied when it is built.
  if (!card) { holdPendingResult(tab, ev); return; }
  // Synthetic PostToolUse hook event + SubagentStop
  const toolNm = card.dataset.toolName || '';
  recordHookEvent(tab, ev.is_error ? 'PostToolUseFailure' : 'PostToolUse', toolNm);
  if (toolNm === 'Agent' || toolNm === 'Task') recordHookEvent(tab, 'SubagentStop', ev.is_error ? 'error' : 'ok');
  // The typed output the SDK delivered with the result: chips, sections and
  // notes on the card; `content` is the readable text for a generic card.
  let typed = null;
  try { typed = applyStructuredResult(tab, card, ev); } catch (e) { console.warn('[claude-panel] typed result failed:', e); }
  if (typed?.content != null) ev = { ...ev, content: typed.content };
  // ── SDK-engine rich cards ──
  if (card.classList.contains('cp-agent-card')) {
    let resultText = '';
    if (Array.isArray(ev.content)) resultText = ev.content.map(b => b?.text || '').filter(Boolean).join('\n');
    else if (typeof ev.content === 'string') resultText = ev.content;
    finalizeAgentCard(tab, ev.tool_use_id, { isError: !!ev.is_error, resultText });
    return;
  }
  if (card.classList.contains('cp-bash-card')) {
    try { updateBashResult(card, ev, tab, typed?.view); return; } catch (e) { console.warn('[claude-panel] bash result failed:', e); }
  }
  if (card.classList.contains('cp-diff-card')) {
    finalizeDiffCard(card, ev, typed?.view);
    if (!ev.is_error) return; // success: stats in the header say it all — skip noisy RESULT text
  }
  // Collapse adjacent repeated MCP tool calls inside this turn (replays batch once at the end)
  if (!tab._replaying && toolNm.startsWith('mcp__')) {
    try { collapseAdjacentMcpTools(card.parentElement || $msgs); } catch {}
  }
  // Plan cards don't have result sections — just mark success/error via border
  if (card.classList.contains('plan-card')) {
    card.style.borderColor = ev.is_error ? 'rgba(255,82,82,0.3)' : 'rgba(100,200,120,0.3)';
    return;
  }
  // SynaBun branded cards get rich result formatting
  if (card.classList.contains('synabun-card')) {
    updateSynaBunResult(card, ev);
    return;
  }
  // The plan-mode entry card says what the mode means; the tool's result is the
  // CLI's instruction text for the model and is not shown (cp-tool-cards.js).
  if (card.classList.contains('cp-plan-enter')) {
    card.classList.remove('tool-streaming');
    card.classList.add(ev.is_error ? 'tool-error' : 'tool-ok');
    return;
  }
  const rLbl = card.querySelector('.tool-result-label');
  const rSec = card.querySelector('.tool-result-content');
  if (!rSec) return;
  rSec.innerHTML = '';
  if (Array.isArray(ev.content)) {
    for (const b of ev.content) {
      if (b.type === 'image') {
        // Image content block — render as <img>
        const data = b.source?.data || b.data || '';
        const mime = b.source?.media_type || b.media_type || 'image/png';
        if (data) {
          const img = document.createElement('img');
          img.src = `data:${mime};base64,${data}`;
          rSec.appendChild(img);
        }
      } else {
        // Text content block (cut for the first view, expandable)
        const text = b.text || b.data || '';
        if (text) appendResultText(rSec, text);
      }
    }
  } else if (typeof ev.content === 'string') {
    appendResultText(rSec, ev.content);
  }
  rLbl.hidden = false; rSec.hidden = false;
  card.classList.add(ev.is_error ? 'tool-error' : 'tool-ok');
}

// ── Control requests (AskUserQuestion, permission prompts) ──
// The global Auto-approve toggle: while it is on, the page answers every
// permission request with Allow (questions, plan approvals and MCP elicitations
// are still shown). It is not a permission mode and never switches one: the
// mode control says that it is on (modeControl in cp/cp-permission-model.js).
let _autoAcceptAll = false;

function handleControlRequest(tab, msg) {
  // Normalize: request may be nested or flat depending on CLI version
  const req = msg.request || msg;
  const requestId = msg.request_id || req.request_id;
  const toolName = req.tool_name;
  const subtype = req.subtype || (toolName ? 'can_use_tool' : undefined);
  console.log('[claude-panel] handleControlRequest:', subtype, toolName, 'request_id:', requestId, 'raw:', JSON.stringify(msg).slice(0, 300));
  if (!requestId) { console.warn('[claude-panel] control_request missing request_id, ignoring'); return; }
  // reattach re-sends every pending request so a reloaded page gets its cards
  // back. One still open here is a duplicate; one already answered is not (the
  // answer may have gone out on the dead socket), so it gets a fresh card.
  if (tab.pendingAskRequestId === requestId
    || tab._permQueue.some(p => p.requestId === requestId)
    || tab.messagesEl?.querySelector(`.active-perm[data-request-id="${CSS.escape(requestId)}"]`)) {
    return;
  }

  // An MCP server asks for input or a sign-in (the bridge sends these only to a
  // panel that declared it can show them).
  if (req.subtype === 'elicitation') {
    tab._permQueue.push({ requestId, req, kind: 'elicit' });
    _showNextPerm(tab);
    return;
  }

  if (toolName === 'AskUserQuestion') {
    // AskUserQuestion: save the request_id — answer is sent via control_response when user picks an option
    tab.pendingAskRequestId = requestId;
    updatePillRunning(tab); // the pill needs you
    // If tool_use block hasn't rendered the ask card yet, render from control_request input
    // Also check askRenderedViaControl to prevent duplicate cards from denial control_requests
    if (!tab.pendingAskToolUseId && !tab.askRenderedViaControl) {
      renderAskUserQuestion(tab, requestId, req.input);
    }
    // Flush buffered answer if user already clicked before control_request arrived
    if (tab.pendingAskBufferedAnswer) {
      const buffered = tab.pendingAskBufferedAnswer;
      tab.pendingAskBufferedAnswer = null;
      console.log('[claude-panel] Flushing buffered ask answer');
      sendAskAnswer(tab, buffered.questions, buffered.answers);
    }
    return;
  }

  // ExitPlanMode: real plan approval — the canUseTool callback is paused
  // server-side until the user decides. Same turn continues on approve.
  if (toolName === 'ExitPlanMode') {
    tab._permQueue.push({ requestId, req, kind: 'plan' });
    _showNextPerm(tab);
    return;
  }

  if (toolName) {
    // Global auto-accept — skip all permission prompts (except AskUserQuestion, handled above)
    if (_autoAcceptAll) {
      sendPermissionResponse(tab, requestId, 'allow');
      return;
    }
    tab._permQueue.push({ requestId, req });
    _showNextPerm(tab);
    return;
  }

  console.warn('[claude-panel] Unhandled control_request:', JSON.stringify(msg).slice(0, 500));
}

// What a query tells the bridge about this tab's session: the permission mode
// (or that the user's own settings should pick it), the tool policy, and what
// this panel can render. Keys a server that predates them ignores.
// ── Greeting (shared/greeting/, lib/greeting/) ──
// What SynaBun says when a person comes back and opens a new chat: one or two sentences in the
// empty state, written by SynaBun ahead of time (this session's model never greets). Only for a
// tab that holds no conversation yet: never a resumed session, a temporary chat or a tab showing
// an automation run (hence the short wait: those are marked right after the tab is made). The
// server decides whether this opening is a return worth greeting; an older server answers nothing.
// Asked from _paintTemporary(), which runs wherever the conversation area is rebuilt. Nothing of it
// is kept on the tab object (what a tab carries over, and what is saved of it, is listed elsewhere).
const _greetingOf = new WeakMap(); // tab → { seq, host, greeting: { id, session } | null }
function _greetingState(tab) {
  let held = _greetingOf.get(tab);
  if (!held) { held = { seq: 0, host: null, greeting: null }; _greetingOf.set(tab, held); }
  return held;
}
function _offerGreetingSoon(tab) {
  if (!tab) return;
  setTimeout(() => { try { _offerGreeting(tab); } catch { /* a tab always opens */ } }, 300);
}
function _offerGreeting(tab) {
  if (!_tabs.includes(tab) || tab.sessionId || tab.temporary || tab.automationRunId || tab.automationActive || tab.running) return;
  const host = tab.messagesEl?.querySelector(':scope > .cp-empty');
  if (!host || host.dataset.greetingAsked === '1') return;
  host.dataset.greetingAsked = '1';
  const held = _greetingState(tab);
  // The conversation area was rebuilt: a new conversation in the same tab is a new opening.
  if (held.host && held.host !== host) { held.seq += 1; held.greeting = null; }
  held.host = host;
  const session = `${tab.id}.${held.seq}`;
  const cwd = tab.project || ddGetValue(_panel?.querySelector('#cp-project')) || '';
  mountGreeting(host, {
    surface: 'claude-panel', session, cwd,
    onOpenMemory: (id) => { if (id) emit('memory:open', { id }); },
    isCurrent: () => !tab.sessionId && !tab.temporary && !tab.automationRunId && held.host === host && tab.messagesEl?.contains(host),
  }).then((greeting) => {
    if (held.host === host) held.greeting = greeting ? { id: greeting.id, session } : null;
  }).catch(() => {});
}

// The greeting a chat opened with goes back once, with its first prompt: the bridge tells the model
// what was said (capability 'greeting'). A temporary chat names nothing, so it takes none.
function _echoGreeting(tab, msg) {
  const held = msg.type === 'query' ? _greetingOf.get(tab) : null;
  if (!held?.greeting?.id) return;
  if (hasCapability(tab, 'greeting') && !tab.temporary) msg.greetingId = held.greeting.id;
  forgetGreeting('claude-panel', held.greeting.session);
  held.greeting = null;
}

function _applySessionOptions(tab, msg) {
  // The greeting this chat opened with goes back once, with its first prompt.
  _echoGreeting(tab, msg);
  // The tab's own mode (statedMode() in cp/cp-permission-model.js: Bypass only
  // as the user's recorded pick). A tab that never picked one leaves it to the
  // user's Claude Code settings (permissions.defaultMode).
  Object.assign(msg, statedMode(tab, { settingsPick: hasCapability(tab, 'permission_modes_v2'), ..._modeBridge(tab) }));
  // (From a statement of Bypass on, the tab may be in Bypass: saved when that is new.)
  if (statementSent(tab, { ..._modeBridge(tab), counted: msg.type === 'query' || msg.type === 'warm' })) saveTabs();
  if (hasCapability(tab, 'tool_policy')) msg.toolPolicy = tab.toolPolicy || 'full';
  // The tab's session settings (/session): the bridge validates them again.
  // A saved Off goes only to a model that can turn thinking off; one that always thinks is named as such
  // (`thinkingAlwaysOn`), so the bridge restarts nothing for the Off it does not get. The tab keeps its Off.
  // (A bridge without 'thinking_effective' gets the settings as saved; sessionWireSettings in cp/cp-session-model.js.)
  const wire = sessionWireSettings(tab.session, _tabModelRow(tab), { effective: hasCapability(tab, 'thinking_effective') });
  if (hasCapability(tab, 'session_settings')) msg.session = wire.session;
  if (wire.thinkingAlwaysOn) msg.thinkingAlwaysOn = true;
  // Think off on a model with effort levels is a pick of its own: sent as 'off'
  // so the bridge disables thinking, or the user's settings' effortLevel applies.
  // (Not on a model that always thinks: the CLI would send adaptive thinking anyway, so the model default is
  // asked for, which is what runs; thinkWireEffort in cp/cp-session-model.js.)
  if (!msg.effort) msg.effort = thinkWireEffort('off', _tabModelRow(tab), { effortOff: hasCapability(tab, 'effort_off'), modelHasEffort: _modelSupportsEffort(tab) });
  // The Claude account this tab runs under (the default account sends nothing).
  if (hasCapability(tab, 'accounts')) msg.accountId = tab.accountId || 'default';
  // A name typed before the first message becomes the new session's title.
  if (hasCapability(tab, 'session_title') && !tab.sessionId && tab.pendingLabel) msg.title = tab.pendingLabel;
  msg.features = ['elicitation', 'task_stop'];
  // A temporary chat says so with every message that can start its session, and sends no title.
  if (applyTemporary(tab, msg).temporary) _paintTemporary(tab);
}

// ── Temporary chat (cp/cp-temporary.js decides, cp/cp-temporary-view.js draws) ──
// The control of a new tab, the pill's mark and the line at the top of the
// conversation, from the tab's state. Called wherever the conversation area is
// rebuilt and when the bridge's hello says whether the control exists.
function _paintTemporary(tab) {
  if (!tab) return;
  paintTemporary(tab, { capable: hasCapability(tab, TEMPORARY_CAPABILITY), onToggle: (on) => _chooseTemporary(tab, on) });
  // The conversation area was (re)built: a new chat may open with SynaBun's greeting.
  _offerGreetingSoon(tab);
}

// The user's choice on a new tab. A process kept ready for the other kind of
// conversation is not this one's: the next keystroke asks for a new one.
function _chooseTemporary(tab, on) {
  if (!chooseTemporary(tab, on, { capable: hasCapability(tab, TEMPORARY_CAPABILITY) })) return;
  updatePillLabel(tab);
  if (tab === activeTab()) { const label = _panel?.querySelector('.cp-session-label'); if (label) label.textContent = tab.label; }
  _paintTemporary(tab);
  saveTabs();
}

// The tab left its temporary chat (New chat, or a session picked before its
// first message): nothing of that conversation stays on it. From here it is
// the tab a new tab would be (newTabState); what identifies it, the owner's
// own settings and its permission mode are carried over (CARRIED_OVER in
// cp/cp-temporary.js, each with its reason). The caller opens the next
// conversation's socket (connectTab) and makes its scroll controller.
function _afterTemporary(tab, sid, label) {
  // Its socket ends with it. The bridge is told to end the session; then the tab stops listening (a
  // socket's handlers act only while it is the tab's own: connectTab) and the socket is closed. Whatever
  // it still delivers, the rest of an interrupted turn included, is handled by nobody.
  const ws = tab.ws;
  if (ws?.readyState === WebSocket.OPEN) { try { ws.send(JSON.stringify({ type: 'dispose' })); } catch {} }
  clearTimeout(tab.reconnectTimer);
  tab.ws = null;
  try { ws?.close(); } catch {}
  // So does its scroll controller, which watches every row of the transcript.
  tab.scrollController?.destroy();
  tab.rowWatcher?.disconnect();
  tab.rowWatcher = null;
  // What the conversation left running or waiting stops with it.
  clearInterval(tab.thinkTimerInterval);
  for (const key of ['_idleStateTimer', '_runningTimeout', '_snapshotTimer', '_compactTimer']) clearTimeout(tab[key]);
  for (const waiting of tab._sessionRequests?.values() || []) { clearTimeout(waiting.timer); try { waiting.reject(new Error('The temporary chat has ended.')); } catch {} }
  // An open history search lists its prompts.
  if (tab === activeTab()) _panel?.querySelector('.cp-rsearch')?.remove();
  tab.terminalAuthView?.dispose();
  tabAfterTemporary(tab, newTabState(sid, label || 'New chat', tab.id));
}

// The tab's temporary chat is over: its socket closed, or the bridge says its
// session is gone. Said once, in the transcript and in the line at the top.
function _temporaryOver(tab, reason, { quiet = false } = {}) {
  const line = endTemporary(tab, reason);
  if (!line) return;
  if (tab.running) finishTab(tab, true);
  if (tab.queue?.length) { tab.queuePaused = true; tab.queueExpanded = true; if (tab === activeTab()) renderQueue(tab); }
  if (!quiet) appendStatus(tab, line);
  _paintTemporary(tab);
}

// The tab's configuration as a query states it, without a prompt. After a
// server restart (or when an idle tab's socket was replaced) the bridge holds
// nothing of this tab but its session id, and whatever reaches it first must
// bring the account, the tool policy, the permission mode and the session
// settings: a query does, and so does every other message that can start the
// CLI process (START_CONFIG_TYPES in cp/cp-restore.js). The pickers show the
// active tab's project, model and effort; another tab states its own.
function _startConfig(tab) {
  const active = tab === activeTab();
  const config = {
    cwd: (active ? ddGetValue(_panel?.querySelector('#cp-project')) : tab.project) || undefined,
    sessionId: tab.sessionId || undefined,
    model: (active ? _getModelId() : tab.model) || undefined,
    effort: (active ? _getEffort() : (tab.effort && tab.effort !== 'off' ? tab.effort : '')) || undefined,
    windowId: _windowId,
  };
  _applySessionOptions(tab, config);
  return config;
}

// Send a message that is not a query to the tab's session. The ones that can
// start its process go with the tab's configuration (see _startConfig).
function _sendControl(tab, msg) {
  tab.ws.send(JSON.stringify(withStartConfig(msg, _startConfig(tab))));
}

// The first keystroke in an idle tab: ask the bridge to start the CLI process
// now, so the message that follows does not wait for it. At most once per idle
// stretch; the bridge ignores it when a process is already there. Never for a
// slash or shell command, an automation tab, or a tab that is running.
const WARM_INTERVAL_MS = 4 * 60 * 1000;
function _maybeWarm(tab, typed) {
  if (!tab || tab.running || tab.automationRunId || !hasCapability(tab, 'warm_start')) return false;
  if (!typed || typed === '/' || typed === '!' || tab.ws?.readyState !== WebSocket.OPEN) return false;
  if (tab._warmSentAt && Date.now() - tab._warmSentAt < WARM_INTERVAL_MS) return false;
  tab._warmSentAt = Date.now();
  const msg = {
    type: 'warm',
    cwd: ddGetValue(_panel?.querySelector('#cp-project')) || undefined,
    sessionId: tab.sessionId || undefined,
    model: _getModelId() || undefined,
    effort: _getEffort() || undefined,
    windowId: _windowId,
  };
  _applySessionOptions(tab, msg);
  tab.ws.send(JSON.stringify(msg));
  return true;
}

// Change some of a tab's session settings and say what happens next: live
// settings apply with the next message, start-level ones restart the session.
function _patchSession(tab, patch, note = '') {
  if (!hasCapability(tab, 'session_settings')) { appendStatus(tab, 'Session settings need a newer SynaBun server: restart it to enable them.'); return false; }
  const before = normalizeSession(tab.session);
  tab.session = normalizeSession({ ...before, ...patch });
  const restarts = changedStartSettings(before, tab.session);
  saveTabs();
  if (tab === activeTab()) renderStatusline(tab);
  const when = restarts.length && tab.sessionId
    ? ` Applies from the next message: the session restarts with the new ${restarts.join(', ')} (the conversation is kept).`
    : ' Applies from the next message.';
  appendStatus(tab, `${note || 'Session settings saved.'}${when}`);
  return true;
}

// Bring the picker's catalog in line with a session's own model list.
function _mergeSessionModelList(sessionModels) {
  const merged = mergeSessionModels(_models, sessionModels);
  if (!merged.changed) return;
  _models = merged.models;
  const $model = _panel?.querySelector('#cp-model');
  const tab = activeTab();
  if (!$model || !tab) return;
  const items = _models.map(m => ({ value: m.id, label: m.label }));
  ddPopulateModels($model, items, _resolveModelValue(items, tab.model || _getDefaultModel()));
  _syncThinkAvailability();
}

// The model list, agents and output styles the tab's session reported, or the
// last ones any session did (a new tab has none of its own yet).
let _sessionInfoSeen = null;
function _sessionInfoFor(tab) {
  if (tab?.sessionInfo) _sessionInfoSeen = tab.sessionInfo;
  return tab?.sessionInfo || _sessionInfoSeen || {};
}

// ── Bypass: can this tab take it, and why not ──
// The bridge runs Bypass as the SDK's bypassPermissions (capability
// `bypass_mode`); the user's Claude Code settings or a policy can turn it off,
// which the server answers per project and account (`bypass_policy`). Claude
// Code enforces it either way: this is what lets the control say so first.
// Bypass exists only against a bridge that announces both `bypass_mode` and
// `mode_statements`: against any other the page states no Bypass, the option
// cannot be picked and a saved Bypass pick waits (cp/cp-permission-model.js).
const _modeBridge = (tab) => ({ numbered: hasCapability(tab, 'mode_statements'), bypass: hasCapability(tab, 'bypass_mode') && hasCapability(tab, 'mode_statements') });
const PLAN_ANSWER_UNSENT = 'Not connected: your answer to the plan was not sent. Answer again once this tab is connected.';
const ASK_ANSWER_UNSENT = 'Not connected: your answer was not sent. Submit it again once this tab is connected.';
const _bypassPolicies = new Map(); // "project\naccount" → { available, reason, source, at, pending? }
const BYPASS_POLICY_TTL_MS = 30_000;
function _bypassPolicyKey(tab) {
  const project = (tab === activeTab() ? ddGetValue(_panel?.querySelector('#cp-project')) : tab.project) || tab.project || '';
  return `${project}\n${tab.accountId || ''}`;
}
function _bypassOffer(tab) {
  const policy = _bypassPolicies.get(_bypassPolicyKey(tab));
  // (The last answer stands while a newer one is on its way.)
  return bypassOffer({ real: _modeBridge(tab).bypass, policy: policy?.at ? policy : null });
}
function _refreshBypassPolicy(tab) {
  if (!tab || !hasCapability(tab, 'bypass_policy')) return;
  const key = _bypassPolicyKey(tab);
  const known = _bypassPolicies.get(key);
  if (known && (known.pending || Date.now() - known.at < BYPASS_POLICY_TTL_MS)) return;
  _bypassPolicies.set(key, { ...(known || {}), pending: true });
  const [project, account] = key.split('\n');
  const query = new URLSearchParams();
  if (project) query.set('project', project);
  if (account) query.set('account', account);
  fetch(`/api/claude-code/bypass-policy?${query}`, { headers: { Accept: 'application/json' } })
    .then(res => (res.ok ? res.json() : null))
    .then((data) => {
      // No answer claims nothing: the option stays offered and Claude Code decides.
      _bypassPolicies.set(key, data?.ok ? { available: data.available !== false, reason: String(data.reason || ''), source: String(data.source || ''), at: Date.now() } : { available: true, reason: '', source: '', at: Date.now() });
    })
    .catch(() => { _bypassPolicies.set(key, { available: true, reason: '', source: '', at: Date.now() }); })
    .finally(() => { const t = activeTab(); if (t && _bypassPolicyKey(t) === key) populateModeDropdown(_panel?.querySelector('#cp-mode'), t); });
}

// ── The mode the settings ask for ──
// What the settings files name as the starting mode (permissions.defaultMode),
// per project and account. Claude Code can decline it (auto mode is not
// available for every model, plan or setting) and start the session in
// Default: /permissions and the mode control's tooltip then say that the
// settings asked for another mode (settingsModeNote() in
// cp/cp-permission-model.js). /permissions reads the rules anyway; the control
// asks for a tab that follows the settings and has a session, where the two
// can differ.
const _settingsAsks = new Map(); // "project\naccount" → { mode, at, pending? }
function _noteSettingsAsk(tab, rules) {
  if (rules) _settingsAsks.set(_bypassPolicyKey(tab), { mode: settingsDefaultMode(rules), at: Date.now() });
  return _settingsAsks.get(_bypassPolicyKey(tab))?.mode || '';
}
function _settingsAsk(tab) {
  const key = _bypassPolicyKey(tab);
  const known = _settingsAsks.get(key);
  if (tab.modeChosen === true || !tab.sessionId) return known?.mode || '';
  if (known && (known.pending || Date.now() - known.at < BYPASS_POLICY_TTL_MS)) return known.mode || '';
  const [project, account] = key.split('\n');
  // (A named Claude account's rules need a server that can answer for it: as in /permissions.)
  const named = !!account && account !== 'default';
  if (named && !hasCapability(tab, 'account_settings')) return known?.mode || '';
  _settingsAsks.set(key, { ...(known || {}), pending: true });
  const params = new URLSearchParams({ project });
  if (named) params.set('account', account);
  fetch(`/api/claude-code/permission-rules?${params}`, { headers: { Accept: 'application/json' } })
    .then(res => (res.ok ? res.json() : null))
    .then((data) => { _settingsAsks.set(key, { mode: settingsDefaultMode(data?.rules), at: Date.now() }); })
    .catch(() => { _settingsAsks.set(key, { mode: '', at: Date.now() }); })
    .finally(() => { const t = activeTab(); if (t && _bypassPolicyKey(t) === key) populateModeDropdown(_panel?.querySelector('#cp-mode'), t); });
  return known?.mode || '';
}

// ── Permission mode: default / acceptEdits / plan / bypassPermissions, and
//    dontAsk / auto with a bridge that accepts them ──
function setPermissionModeUI(tab, mode, { announce = true } = {}) {
  if (!PERMISSION_MODES.includes(mode)) return;
  // Bypass only where it is real and not turned off: otherwise the tab keeps
  // its mode and is told why.
  if (mode === BYPASS_MODE) {
    const offer = _bypassOffer(tab);
    if (!offer.available) {
      appendWarn(tab, offer.reason);
      if (tab === activeTab()) populateModeDropdown(_panel?.querySelector('#cp-mode'), tab);
      return;
    }
  }
  pickMode(tab, mode);
  if (tab.planMode) _planEntered(tab);
  // New tabs inherit the approval mode, never plan: it would run them in plan with
  // the toggle off. Auto, Don't Ask and Bypass are a choice per tab, never a default.
  // (Not from a temporary tab: nothing of it is saved, its pick included.)
  if (!keepsNothing(tab)) { if (isDefaultableMode(mode)) storage.setItem(STOR.permissionMode, mode); }
  _paintMode(tab);
  // Said to the tab's session at once (_stateOwnMode); the session's answer
  // says it in the transcript. A tab with no session to tell says it here.
  if (_stateOwnMode(tab)) { /* confirmed by the session's mode_changed */ }
  else if (mode === BYPASS_MODE) {
    appendWarn(tab, 'Permission mode: Bypass. Every tool runs without asking in this tab, until you pick another mode.');
  } else if (announce) {
    appendStatus(tab, `Permission mode: ${MODE_LABELS[mode] || mode}`);
  }
  saveTabs();
}

// Say the tab's own mode to its session now: a pick, leaving plan mode, or the
// tab saying its mode again (modeStatement() in cp/cp-permission-model.js).
// Running or idle: an idle session still starts turns by itself (a background
// task, a scheduled wakeup), and a tab that left Bypass must not stay in it
// until its next message. A tab without a session says it with its next query.
// While the socket is down the statement waits for it (reattach_result).
// Returns whether it was sent.
function _stateOwnMode(tab, { quiet = false } = {}) {
  if (!(tab.running || (tab.sessionId && !tab.automationActive))) return false;
  if (tab.ws?.readyState !== WebSocket.OPEN) { tab.modeUnsent = true; return false; }
  tab.ws.send(JSON.stringify({ type: 'set_permission_mode', ...modeStatement(tab, _modeBridge(tab)) }));
  if (statementSent(tab, _modeBridge(tab))) saveTabs();
  tab.modeUnsent = false;
  if (quiet) tab._quietSeq = tab.modeSeq;
  return true;
}

// The tab's session says which mode it is in: a turn's init, a status, the
// bridge's mode_changed, the answer to reattach. sessionReport() in
// cp/cp-permission-model.js decides what that changes: a report older than the
// tab's latest statement changes nothing of the tab's own, a Bypass that is
// not the tab's is not taken, and when the session is behind a statement that
// was not sent to it the tab says its mode again. Returns the model's verdict.
function _sessionSaysMode(tab, mode, from, carrier) {
  const numbered = hasCapability(tab, 'mode_statements');
  const wasPlan = tab.planMode;
  const verdict = sessionReport(tab, numbered && typeof mode !== 'string' ? '' : mode, from, { seq: carrier?.modeSeq, numbered, mayBypass: carrier?.mayBypass, switching: carrier?.switching, failed: carrier?.failed, rev: carrier?.modeRev, revOf: carrier?.modeRevOf });
  if (verdict.restate) _stateOwnMode(tab, { quiet: true });
  if (tab.planMode && !wasPlan) _planEntered(tab);
  _paintMode(tab);
  // (Also when only what the tab knows of its session changed: whether it may be in Bypass is restored by a reload.)
  if (verdict.changed || verdict.warned) saveTabs();
  return verdict;
}

// The mode control, the plan toggle and the statusline, from the tab's state.
function _paintMode(tab) {
  if (!tab || tab !== activeTab()) return;
  const $plan = _panel?.querySelector('#cp-plan-toggle');
  if ($plan) $plan.classList.toggle('active', !!tab.planMode);
  try { renderStatusline(tab); } catch {}
  populateModeDropdown(_panel?.querySelector('#cp-mode'), tab);
}

// The tab entered plan mode: what was captured of an earlier plan is not this one's.
function _planEntered(tab) {
  tab._planContent = null; tab._planContentCaptured = false; tab.planFilePath = '';
  tab._editedPlanContent = null; tab._planModeStartedAt = Date.now();
  tab._planModeStartMsgIndex = tab.messagesEl?.querySelectorAll('.msg.msg-assistant').length || 0;
}

// The tab leaves plan mode without naming a mode (the plan toggle, /plan, the
// post-plan card): back to the mode it was in before it entered plan mode, the
// user's pick or following their settings, and said to its session at once, so
// a live session leaves plan mode too.
function _leavePlanUI(tab, { announce = true } = {}) {
  if (!leavePlanMode(tab)) return false;
  _paintMode(tab);
  if (!_stateOwnMode(tab) && announce) appendStatus(tab, 'Plan mode OFF');
  saveTabs();
  return true;
}

// A button of the plan card approved the plan: the user's pick of the mode it
// continues in. The tab takes it first, so the answer carries the number of
// that statement. Returns the answer as it is sent.
function _planApproved(tab, inner) {
  const mode = inner.planDecision;
  pickMode(tab, mode === 'acceptEdits' || mode === BYPASS_MODE ? mode : 'default');
  if (tab.ws?.readyState === WebSocket.OPEN) statementSent(tab, _modeBridge(tab));
  return hasCapability(tab, 'mode_statements') ? { ...inner, modeSeq: tab.modeSeq } : inner;
}

// The post-plan card's "Continue with implementation" while the plan's approval
// is still pending: the answer to that approval. The plan as edited goes back
// as the tool's input (Claude Code reads `plan` from the approved input and
// takes it as the plan), and the plan leaves to the mode the tab was in before
// it entered plan mode. Returns false when no approval is pending.
function _approvePendingPlan(tab) {
  const pending = tab._pendingPlan;
  if (!pending || !tab._activePerm || tab.ws?.readyState !== WebSocket.OPEN) return false;
  const numbered = hasCapability(tab, 'mode_statements');
  const exit = planExitTarget(tab, { bypass: _bypassOffer(tab).available });
  const plan = String(pending.req?.input?.plan || '').trim();
  const edited = String(tab._editedPlanContent || '').trim();
  leavePlanMode(tab);
  _sendControlInner(tab, pending.requestId, {
    behavior: 'allow',
    planDecision: exit.planDecision,
    ...(numbered ? { planExit: exit.planExit, modeSeq: tab.modeSeq } : {}),
    ...(edited && edited !== plan ? { updatedInput: { ...(pending.req?.input || {}), plan: edited } } : {}),
  });
  if (statementSent(tab, _modeBridge(tab))) saveTabs();
  delete tab._editedPlanContent;
  tab._pendingPlan = null;
  // The approval card is answered: it is locked as its own buttons would lock it.
  const card = tab.messagesEl?.querySelector(`.cp-plan-approval-card[data-request-id="${CSS.escape(pending.requestId)}"]`);
  if (card) {
    card.classList.remove('active-perm');
    card.classList.add('resolved');
    card.querySelectorAll('button, textarea').forEach(n => { n.disabled = true; });
    const badge = card.querySelector('.perm-status');
    if (badge) { badge.textContent = 'Approved'; badge.hidden = false; }
  }
  recordHookEvent(tab, 'PermissionRequest', 'plan approved (edited)');
  _paintMode(tab);
  saveTabs();
  tab._activePerm = false;
  showThinking(tab);
  setRunning(tab, true);
  _showNextPerm(tab);
  return true;
}

// Send a control_response with an arbitrary inner payload (the cards' answers).
// Keeps the double-nested envelope the bridge normalizes.
// Returns whether it was sent: an answer is shown as given only then.
function _sendControlInner(tab, requestId, inner) {
  if (!tab.ws || tab.ws.readyState !== WebSocket.OPEN) return false;
  console.log('[claude-panel] control_response:', requestId, JSON.stringify(inner).slice(0, 200));
  tab.ws.send(JSON.stringify({
    type: 'control_response',
    request_id: requestId,
    response: { subtype: 'success', request_id: requestId, response: inner },
  }));
  return true;
}

function _showNextPerm(tab) {
  if (tab._activePerm) return;
  const next = tab._permQueue.shift();
  if (!next) { _flushMsgBuffer(tab); return; }
  tab._activePerm = true;

  const finishPerm = () => {
    tab._activePerm = false;
    showThinking(tab);
    setRunning(tab, true);
    _showNextPerm(tab);
  };

  if (next.kind === 'elicit') {
    hideThinking(tab);
    setRunning(tab, false);
    renderElicitationCard(tab, next.requestId, next.req, {
      sendResponse: (rid, inner) => _sendControlInner(tab, rid, inner),
      onResolved: (action) => {
        recordHookEvent(tab, 'Elicitation', `${next.req.server_name || 'MCP'}: ${action}`);
        finishPerm();
      },
    });
    notify('panel', NOTIF_TYPE.ASK, tab.label || 'Claude Code', { tabId: tab.id });
    return;
  }

  if (next.kind === 'plan') {
    hideThinking(tab);
    setRunning(tab, false);
    // Kept while the card waits: the post-plan card can answer it too (_approvePendingPlan).
    tab._pendingPlan = { requestId: next.requestId, req: next.req };
    renderPlanApprovalCard(tab, next.requestId, next.req, {
      // An approval is the user's pick of the mode the plan continues in (_planApproved).
      // Nothing is picked and nothing is shown as answered unless the answer can be sent.
      sendResponse: (rid, inner) => {
        if (tab.ws?.readyState !== WebSocket.OPEN) { appendStatus(tab, PLAN_ANSWER_UNSENT); return false; }
        return _sendControlInner(tab, rid, inner?.behavior === 'allow' ? _planApproved(tab, inner) : inner);
      },
      // The plan as changed in the editor, if it was: that is what gets approved.
      editedPlan: () => tab._editedPlanContent || '',
      // The CLI's "approve and bypass permissions", where this tab can take Bypass.
      bypass: _bypassOffer(tab),
      onApproved: (mode) => {
        tab._pendingPlan = null;
        _paintMode(tab);
        recordHookEvent(tab, 'PermissionRequest', `plan approved (${mode})`);
        saveTabs();
        finishPerm();
      },
      onKeepPlanning: () => {
        tab._pendingPlan = null;
        recordHookEvent(tab, 'PermissionDenied', 'keep planning');
        finishPerm();
      },
    });
    notify('panel', NOTIF_TYPE.ASK, tab.label || 'Claude Code', { tabId: tab.id });
    return;
  }

  hideThinking(tab);
  setRunning(tab, false);
  renderPermissionCard(tab, next.requestId, next.req, {
    sendResponse: (rid, inner) => _sendControlInner(tab, rid, inner),
    // "Always" sends the CLI's suggested rules (cp-permission-model.js), not a
    // blanket allow for the whole tool: nothing is remembered client-side.
    canInterrupt: hasCapability(tab, 'deny_interrupt'),
    onResolved: (behavior, always, extra = {}) => {
      if (extra.granted?.length) { tab.grantedRules = [...(tab.grantedRules || []), ...extra.granted].slice(-100); }
      // "Deny and stop" ends the turn: its result is an interrupt, not a failure.
      if (extra.interrupt) tab._abortedAt = Date.now();
      recordHookEvent(tab, behavior === 'deny' ? 'PermissionDenied' : 'PermissionRequest', behavior === 'deny' ? 'denied' : (always ? 'always' : 'allowed'));
      // A deny is in-band: the agent continues, nothing is killed, so the
      // queue and the buffer stay intact.
      finishPerm();
    },
  });
  notify('panel', NOTIF_TYPE.ACTION, tab.label || 'Claude Code', { tabId: tab.id });
}

/** Detect SynaBun skill ask cards by question/header text or known menu option labels */
function _isSynaBunAsk(questions) {
  const _SB_OPTS = /\b(Brainstorm Ideas|Audit Memories|Memorize Context|Memory Health|Search Memories|Auto Changelog)\b/;
  for (const q of questions) {
    const txt = q.question || q.text || q.header || '';
    if (/synabun/i.test(txt) || /synabun/i.test(q.header || '')) return true;
    const labels = (q.options || []).map(o => typeof o === 'string' ? o : (o.label || o.value || '')).join(' ');
    if (_SB_OPTS.test(labels)) return true;
  }
  return false;
}

function renderAskUserQuestion(tab, requestId, input) {
  const $msgs = tab.messagesEl;
  if (!$msgs) return;
  // DOM-level dedup: if an active (non-submitted) ask card already exists, skip
  const existing = $msgs.querySelector('.ask-card .ask-submit:not([disabled])');
  if (existing) return;
  hideThinking(tab);
  tab.askRenderedViaControl = true;
  notify('panel', NOTIF_TYPE.ASK, tab.label || 'Claude Code', { tabId: tab.id });

  // Normalize: accept questions array, single question object, or flat input
  const questions = Array.isArray(input?.questions) ? input.questions
    : (input?.question || input?.text || input?.options) ? [input]
    : input ? [input] : [];
  const allQuestions = input.questions || questions;
  const el = document.createElement('div');
  el.className = 'msg msg-assistant';
  el.dataset.workerQuestionId = requestId;

  const avatar = document.createElement('div');
  avatar.className = 'msg-avatar';
  avatar.innerHTML = CLAUDE_ICON;
  el.appendChild(avatar);

  const wrap = document.createElement('div');
  wrap.className = 'msg-content';

  // Batched answer collection
  const pendingAnswers = {};
  const totalQuestions = questions.length;
  const submitBar = document.createElement('div');
  submitBar.className = 'ask-submit-bar';
  const submitBtn = document.createElement('button');
  submitBtn.className = 'ask-submit';
  submitBtn.disabled = true;
  submitBtn.textContent = `Submit (0/${totalQuestions})`;
  submitBar.appendChild(submitBtn);

  function updateSubmitState() {
    const answered = Object.keys(pendingAnswers).length;
    submitBtn.textContent = `Submit (${answered}/${totalQuestions})`;
    submitBtn.disabled = answered < totalQuestions;
  }

  for (const q of questions) {
    const questionText = q.question || q.text || q.header || '';
    const isMultiSelect = q.multiSelect === true;
    const card = document.createElement('div');
    card.className = 'ask-card';

    // SynaBun-branded card
    if (_isSynaBunAsk([q])) {
      card.classList.add('synabun-ask');
      const bgLogo = document.createElement('div');
      bgLogo.className = 'synabun-ask-bg-logo';
      bgLogo.innerHTML = '<img src="logoHD.png" alt="">';
      card.appendChild(bgLogo);
    }

    if (q.header) {
      const hdr = document.createElement('div');
      hdr.className = 'ask-header';
      hdr.textContent = q.header;
      card.appendChild(hdr);
    }
    if (questionText && questionText !== q.header) {
      const qEl = document.createElement('div');
      qEl.className = 'ask-question';
      qEl.textContent = questionText;
      card.appendChild(qEl);
    }

    if (isMultiSelect) {
      const hint = document.createElement('div');
      hint.className = 'ask-multi-hint';
      hint.textContent = 'Select all that apply';
      card.appendChild(hint);
    }

    if (q.options?.length) {
      const opts = document.createElement('div');
      opts.className = 'ask-options';
      if (isMultiSelect) opts.classList.add('multi');
      // Detect changelog ask — has both "Save as-is" and "Edit first" options
      const optLabels = q.options.map(o => typeof o === 'string' ? o : (o.label || o.value || ''));
      const isChangelogAsk = optLabels.some(l => /save as.is/i.test(l)) && optLabels.some(l => /edit first/i.test(l));
      for (const opt of q.options) {
        const optLabel = typeof opt === 'string' ? opt : (opt.label || opt.value || String(opt));
        const optDesc = typeof opt === 'string' ? '' : (opt.description || '');
        const btn = document.createElement('button');
        btn.className = 'ask-option';
        const optWrap = document.createElement('span');
        optWrap.className = 'ask-option-wrap';
        const lbl = document.createElement('span');
        lbl.className = 'ask-option-label';
        lbl.textContent = optLabel;
        optWrap.appendChild(lbl);
        if (optDesc) {
          const desc = document.createElement('span');
          desc.className = 'ask-option-desc';
          desc.textContent = optDesc;
          optWrap.appendChild(desc);
        }
        btn.appendChild(optWrap);
        btn.addEventListener('click', () => {
          // Changelog "Edit first" — bypass batch, trigger editor directly
          if (isChangelogAsk && /edit first/i.test(optLabel)) {
            // (A temporary chat writes no draft file.)
            if (keepsNothing(tab)) { appendStatus(tab, temporaryBlocks(tab, 'plan-file')); return; }
            opts.querySelectorAll('.ask-option').forEach(b => { b.disabled = true; });
            btn.classList.add('selected');
            tab._changelogAsk = { questions: allQuestions, questionText };
            const changelogText = extractPlanText(tab);
            if (!changelogText) {
              appendStatus(tab, 'No changelog content found to edit.');
              opts.querySelectorAll('.ask-option').forEach(b => { b.disabled = false; });
              btn.classList.remove('selected');
              return;
            }
            fetch('/api/create-plan', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ content: changelogText }),
            }).then(r => r.json()).then(result => {
              if (result.ok) {
                emit('open-changelog-editor', { filePath: result.path, tabId: tab.id });
              } else {
                appendStatus(tab, 'Failed to create changelog draft.');
                opts.querySelectorAll('.ask-option').forEach(b => { b.disabled = false; });
                btn.classList.remove('selected');
              }
            }).catch(() => {
              appendStatus(tab, 'Failed to create changelog draft.');
              opts.querySelectorAll('.ask-option').forEach(b => { b.disabled = false; });
              btn.classList.remove('selected');
            });
            return;
          }
          // Batched selection — toggle freely, don't send yet
          // Clicking an option clears any custom typed answer
          const cardTextInput = card.querySelector('.ask-text-input');
          if (cardTextInput) cardTextInput.value = '';
          if (isMultiSelect) {
            btn.classList.toggle('selected');
            const selected = [];
            opts.querySelectorAll('.ask-option.selected').forEach(b => {
              selected.push(b.querySelector('.ask-option-label').textContent);
            });
            if (selected.length > 0) pendingAnswers[questionText] = selected.join(', ');
            else delete pendingAnswers[questionText];
          } else {
            opts.querySelectorAll('.ask-option').forEach(b => b.classList.remove('selected'));
            btn.classList.add('selected');
            pendingAnswers[questionText] = optLabel;
          }
          updateSubmitState();
        });
        opts.appendChild(btn);
      }
      card.appendChild(opts);
    }
    // Text input — always present. When options also exist, acts as "write your own" override.
    const hasOptions = !!q.options?.length;
    if (hasOptions) {
      const divider = document.createElement('div');
      divider.className = 'ask-or-type';
      divider.textContent = 'Or type your own answer';
      card.appendChild(divider);
    }
    const textInput = document.createElement('input');
    textInput.type = 'text';
    textInput.className = 'ask-text-input';
    textInput.placeholder = hasOptions ? 'Custom answer\u2026' : 'Type your answer...';
    textInput.addEventListener('input', () => {
      const value = textInput.value.trim();
      if (value) {
        // Typing overrides any option selection
        const optsEl = card.querySelector('.ask-options');
        if (optsEl) optsEl.querySelectorAll('.ask-option.selected').forEach(b => b.classList.remove('selected'));
        pendingAnswers[questionText] = value;
      } else {
        // Empty input — fall back to selected option if any
        const selectedLbl = card.querySelector('.ask-options .ask-option.selected .ask-option-label');
        if (selectedLbl) pendingAnswers[questionText] = selectedLbl.textContent;
        else delete pendingAnswers[questionText];
      }
      updateSubmitState();
    });
    card.appendChild(textInput);
    card.dataset.question = questionText;
    // Options can carry a preview (a mockup, a code sample): shown for the one
    // picked or hovered. A note can go with the answer when the bridge keeps it.
    try { decorateAskCard(card, { ...q, question: questionText }, { notes: hasCapability(tab, 'ask_annotations') }); } catch {}
    wrap.appendChild(card);
  }

  // Submit button — sends all answers as a batch
  submitBtn.addEventListener('click', () => {
    // An answer is shown as given only once it can be sent: until then the card stays as it is.
    if (!tab.automationRunId && tab.ws?.readyState !== WebSocket.OPEN) { appendStatus(tab, ASK_ANSWER_UNSENT); return; }
    wrap.querySelectorAll('.ask-option').forEach(b => { b.disabled = true; });
    wrap.querySelectorAll('.ask-text-input, .ask-notes').forEach(i => { i.disabled = true; });
    submitBtn.disabled = true;
    submitBtn.textContent = 'Submitted';
    // What was answered stays readable on the card.
    const annotations = askAnnotations(wrap, pendingAnswers);
    wrap.querySelectorAll('.ask-card').forEach((c) => {
      const question = c.dataset.question || '';
      if (pendingAnswers[question]) markAskAnswered(c, { [question]: pendingAnswers[question] });
    });
    sendAskAnswer(tab, allQuestions, pendingAnswers, annotations);
  });
  wrap.appendChild(submitBar);

  el.appendChild(wrap);
  $msgs.appendChild(el);
  setRunning(tab, false);
  if (tab === activeTab()) scrollEnd();
}

function sendPermissionResponse(tab, requestId, behavior, always = false) {
  if (!tab.ws || tab.ws.readyState !== WebSocket.OPEN) return;
  console.log('[claude-panel] sendPermissionResponse:', behavior, 'request_id:', requestId, 'always:', always);
  tab.ws.send(JSON.stringify({
    type: 'control_response',
    request_id: requestId,
    response: { subtype: 'success', request_id: requestId, response: { behavior, always } },
  }));
  showThinking(tab);
  setRunning(tab, true);
}

// ── UI helpers (per-tab) ──
function appendUser(tab, text, images, files) {
  const $msgs = tab.messagesEl;
  if (!$msgs) return;
  const el = document.createElement('div'); el.className = 'msg msg-user';
  const bubble = document.createElement('div'); bubble.className = 'msg-bubble';
  if (files?.length) {
    for (const f of files) {
      const chip = document.createElement('div');
      chip.className = 'msg-file-chip';
      chip.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:14px;height:14px;vertical-align:middle;margin-right:4px;opacity:0.7"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>';
      chip.appendChild(document.createTextNode(f.name || f.path?.split(/[/\\]/).pop() || 'file'));
      chip.style.cssText = 'display:inline-flex;align-items:center;padding:2px 8px;border-radius:4px;background:rgba(255,255,255,0.08);font-size:12px;margin-bottom:4px;opacity:0.85;';
      bubble.appendChild(chip);
    }
  }
  if (images?.length) {
    for (const img of images) {
      const imgEl = document.createElement('img');
      imgEl.src = `data:${img.mediaType};base64,${img.base64}`;
      imgEl.style.cssText = 'max-width:min(200px,100%);max-height:150px;object-fit:contain;border-radius:6px;margin-bottom:4px;display:block;';
      bubble.appendChild(imgEl);
    }
  }
  if (text) { const txt = document.createTextNode(text); bubble.appendChild(txt); }
  el.appendChild(bubble); $msgs.appendChild(el);
  // Sending a message re-pins auto-follow even if the user had scrolled up
  if (tab === activeTab()) scrollEnd(true);
  scheduleSessionSnapshotSave(tab);
}

// ── Checkpoint / rewind (SDK engine) ──
// The SDK replays sent user messages with a uuid; we stamp the newest
// un-stamped user row so a hover affordance can rewind files to that point.
function _stampUserMessageUuid(tab, uuid) {
  const $msgs = tab.messagesEl;
  if (!$msgs || !uuid) return;
  const last = $msgs.lastElementChild;
  let row = (last?.classList?.contains('msg-user') && !last.dataset.uuid) ? last : null;
  if (!row) {
    const rows = [...$msgs.querySelectorAll('.msg-user')].reverse();
    row = rows.find(r => !r.dataset.uuid);
  }
  if (!row) return;
  row.dataset.uuid = uuid;
  if (!tab.sdkMode) return;
  _attachRewindButton(tab, row, uuid);
}

// "Rewind to here" on a prompt row. Also called for the rows of a restored
// snapshot, which kept their uuid but lost the button's listener.
function _attachRewindButton(tab, row, uuid) {
  // No rewind on an automation tab: its run is not this tab's socket session.
  if (!tab || !row || !uuid || tab.automationRunId || row.querySelector('.cp-rewind-btn')) return;
  // Nor on a temporary chat: it keeps no checkpoints and no transcript, so there is nothing to rewind or fork.
  if (keepsNothing(tab)) return;
  const btn = document.createElement('button');
  btn.className = 'cp-rewind-btn';
  btn.textContent = '↺ Rewind to here';
  btn.title = 'Restore files to their state before this message (conversation is kept)';
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (tab.running) { appendStatus(tab, 'Rewind is unavailable while Claude is working.'); return; }
    if (!tab.sdkMode) { appendStatus(tab, 'Rewind needs a connected Claude Code session.'); return; }
    if (row.querySelector('.cp-rewind-confirm')) return;
    const pop = document.createElement('div');
    pop.className = 'cp-rewind-confirm';
    pop.innerHTML = `<div class="cp-rewind-confirm-text">Restore files to the state before this message? The conversation stays; files are rewound.</div>
      <div class="cp-rewind-confirm-actions"><button class="cp-rewind-no">Cancel</button><button class="cp-rewind-yes">Rewind files</button></div>`;
    // What the rewind would change, before the user confirms it.
    if (hasCapability(tab, 'session_requests')) {
      const textEl = pop.querySelector('.cp-rewind-confirm-text');
      const preview = document.createElement('div');
      preview.className = 'cp-rewind-confirm-text cp-rewind-preview';
      preview.textContent = 'Checking what would change…';
      textEl.after(preview);
      _sessionRequest(tab, 'rewind_preview', { userMessageUuid: uuid })
        .then((r) => { preview.textContent = rewindPreviewText(r); if (r.canRewind === false) pop.querySelector('.cp-rewind-yes').disabled = true; })
        .catch((err) => { preview.textContent = `No preview: ${err.message}`; });
    }
    // The conversation too (the model forgets this prompt and what followed),
    // or a copy of the conversation up to here in a new tab.
    const before = entryBefore(row);
    const actions = pop.querySelector('.cp-rewind-confirm-actions');
    if (before && hasCapability(tab, 'conversation_rewind')) {
      const both = document.createElement('button');
      both.className = 'cp-rewind-yes cp-rewind-convo';
      both.textContent = 'Rewind files and conversation';
      both.title = 'Restore the files, and take the conversation back to before this message. The prompt returns to the input.';
      both.addEventListener('click', () => {
        pop.remove();
        tab._rewindRow = row;
        if (tab.ws?.readyState === WebSocket.OPEN) _sendControl(tab, { type: 'rewind_conversation', messageUuid: before, userMessageUuid: uuid });
      });
      actions.appendChild(both);
    }
    if (before && tab.sessionId && sessionActionsAvailable(tab)) {
      const fork = document.createElement('button');
      fork.className = 'cp-rewind-no cp-rewind-fork';
      fork.textContent = 'Fork from here';
      fork.title = 'Open a copy of the conversation up to before this message in a new tab.';
      fork.addEventListener('click', () => {
        pop.remove();
        const title = forkTitle(tab.label);
        // The server finds where the copy ends from the transcript (the entry
        // this prompt follows); `before` is this page's own answer, a fallback.
        forkClaudeSession(tab.sessionId, { beforeMessageId: uuid, upToMessageId: before, title, project: tab.project }).then((r) => {
          storage.setItem(LABEL_PREFIX + r.sessionId, title);
          const t = createTab(r.sessionId, title);
          if (t) { t.project = tab.project; saveTabs(); }
        }).catch(err => appendStatus(tab, `Could not fork: ${err.message}`));
      });
      actions.appendChild(fork);
    }
    pop.querySelector('.cp-rewind-no').addEventListener('click', () => pop.remove());
    pop.querySelector('.cp-rewind-yes').addEventListener('click', () => {
      pop.remove();
      if (tab.ws?.readyState === WebSocket.OPEN) {
        _sendControl(tab, { type: 'rewind', userMessageUuid: uuid });
      }
    });
    row.appendChild(pop);
  });
  row.appendChild(btn);
}

// ── Shared 1s think ticker ──
// One interval services every thinking row — N running tabs used to mean N
// independent setIntervals all writing to (mostly hidden) DOM. Only the
// active tab gets a DOM write per tick; background timer text refreshes on
// activation since elapsed time derives from sendStartedAt, not tick counts.
let _thinkTickerId = null;
const _thinkingTabs = new Set();

function _refreshThinkTimer(tab) {
  if (!tab?.thinkingEl || !tab.sendStartedAt) return;
  const sec = Math.round((Date.now() - tab.sendStartedAt) / 1000);
  if (tab._thinkTimerEl) tab._thinkTimerEl.textContent = sec > 0 ? `${sec}s` : '';
}

function _thinkTick() {
  const act = activeTab();
  for (const tab of _thinkingTabs) {
    if (tab.closed || !_tabs.includes(tab)) { _thinkingTabs.delete(tab); continue; }
    if (tab !== act) continue; // hidden timer text refreshes on tab activation
    _refreshThinkTimer(tab);
  }
  if (!_thinkingTabs.size && _thinkTickerId) { clearInterval(_thinkTickerId); _thinkTickerId = null; }
}

function showThinking(tab) {
  if (tab?._agentScope) return; // scopes never own a thinking row
  hideThinking(tab);
  const $msgs = tab.messagesEl;
  if (!$msgs) return;
  // Use sendStartedAt for total elapsed since user pressed send (persists across repositions)
  if (!tab.sendStartedAt) tab.sendStartedAt = Date.now();
  tab.thinkStartedAt = tab.sendStartedAt;
  const el = document.createElement('div'); el.className = 'thinking';
  el.innerHTML = '<div class="think-avatar">' + CLAUDE_ICON + '</div><div class="think-dots"><span></span><span></span><span></span></div><span class="think-timer"></span>';
  $msgs.appendChild(el); tab.thinkingEl = el;
  tab._thinkTimerEl = el.querySelector('.think-timer');
  _thinkingTabs.add(tab);
  if (!_thinkTickerId) _thinkTickerId = setInterval(_thinkTick, 1000);
  _refreshThinkTimer(tab);
  if (tab === activeTab()) scrollEnd();
}
function hideThinking(tab) {
  _thinkingTabs.delete(tab);
  if (!_thinkingTabs.size && _thinkTickerId) { clearInterval(_thinkTickerId); _thinkTickerId = null; }
  if (tab.thinkTimerInterval) { clearInterval(tab.thinkTimerInterval); tab.thinkTimerInterval = null; } // legacy per-tab field
  tab._thinkTimerEl = null;
  tab.thinkStartedAt = null;
  if (tab.thinkingEl) { tab.thinkingEl.remove(); tab.thinkingEl = null; }
}

function appendStatus(tab, text) {
  const $msgs = tab.messagesEl; if (!$msgs) return;
  const el = document.createElement('div'); el.className = 'msg-status'; el.textContent = text;
  $msgs.appendChild(el); pruneMessages($msgs); if (tab === activeTab()) scrollEnd();
  scheduleSessionSnapshotSave(tab);
  return el;
}
function appendError(tab, text) {
  const $msgs = tab.messagesEl; if (!$msgs) return;
  const el = document.createElement('div'); el.className = 'msg-error'; el.textContent = text;
  $msgs.appendChild(el); pruneMessages($msgs); if (tab === activeTab()) scrollEnd();
  scheduleSessionSnapshotSave(tab);
  return el;
}
// Amber, between status (grey, ignorable) and error (red, fatal): something went
// wrong and was worked around, and the user should know the session is degraded.
function appendWarn(tab, text) {
  const $msgs = tab.messagesEl; if (!$msgs) return;
  const el = document.createElement('div'); el.className = 'msg-warn'; el.textContent = text;
  $msgs.appendChild(el); pruneMessages($msgs); if (tab === activeTab()) scrollEnd();
  scheduleSessionSnapshotSave(tab);
  return el;
}

function scrollEnd(force) {
  const tab = activeTab();
  const $msgs = tab?.messagesEl;
  if (!$msgs) return;
  const controller = tab.scrollController || createStickyScrollController($msgs);
  tab.scrollController = controller;
  controller?.scrollToBottom({ force: !!force });
}

// ── DOM pruning ──
// Prevent unbounded DOM growth by removing oldest messages when threshold exceeded.
const MAX_MSG_CHILDREN = 600;
const PRUNE_BATCH = 150;

function pruneMessages($msgs) {
  // _pruneCap: raised when the user loaded earlier history into this transcript.
  const max = $msgs?._pruneCap || MAX_MSG_CHILDREN;
  if (!$msgs || $msgs.childElementCount <= max) return;
  const removeCount = Math.min(PRUNE_BATCH, $msgs.childElementCount - (max - PRUNE_BATCH));
  for (let i = 0; i < removeCount; i++) {
    const child = $msgs.firstElementChild;
    if (!child) break;
    child.remove();
  }
}

const RUNNING_TIMEOUT_MS = 10 * 60 * 1000; // 10 minutes — safety net for stuck running state

function setRunning(tab, r) {
  tab.running = r;
  // Clear any previous running timeout
  if (tab._runningTimeout) { clearTimeout(tab._runningTimeout); tab._runningTimeout = null; }
  if (r) {
    tab._lastWsActivity = Date.now();
    // Safety timeout: if running=true for too long with no WS activity, force finish
    tab._runningTimeout = setTimeout(() => {
      if (tab.running && (!tab._lastWsActivity || Date.now() - tab._lastWsActivity > RUNNING_TIMEOUT_MS - 5000)) {
        console.warn('[claude-panel] Running timeout for tab', tab.id, '— forcing finish');
        finishTab(tab, true);
        appendStatus(tab, 'Session timed out — no response received.');
        notify('panel', NOTIF_TYPE.ERROR, tab.label || 'Claude Code', { tabId: tab.id });
      }
    }, RUNNING_TIMEOUT_MS);
  }
  updatePillRunning(tab);
  if (tab !== activeTab()) return;
  const $send = _panel?.querySelector('#cp-send');
  const $input = _panel?.querySelector('#cp-input');
  if (!$send || !$input) return;
  $send.disabled = false;
  if (r) {
    // Keep input enabled for /btw — user can type while Claude runs
    $input.disabled = false;
    _updateSendIcon($send, $input);
  } else {
    $send.classList.remove('abort'); $send.classList.remove('btw'); $send.classList.remove('queue-mode'); $send.innerHTML = _ICON_SEND; $input.disabled = false; $input.focus();
  }
}

// Dynamic send icon: while running, show queue icon if text present (default), stop icon if empty
const _ICON_STOP = '<svg viewBox="0 0 24 24"><rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor"/></svg>';
const _ICON_SEND = '<svg viewBox="0 0 24 24"><path d="M5 12h14" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"/><path d="M12 5l7 7-7 7" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" fill="none"/></svg>';
const _ICON_QUEUE_SEND = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><line x1="6" y1="7" x2="18" y2="7"/><line x1="6" y1="12" x2="18" y2="12"/><line x1="6" y1="17" x2="18" y2="17"/></svg>';
function _updateSendIcon($send, $input, forceShift) {
  if (!$send || !$input) return;
  const tab = activeTab();
  if (!tab?.running) return;
  const hasText = $input.value.trim().length > 0;
  $send.disabled = false;
  if (hasText) {
    $send.classList.remove('abort');
    if (forceShift) {
      // Shift held: show /btw send arrow
      $send.classList.add('btw'); $send.classList.remove('queue-mode');
      $send.innerHTML = _ICON_SEND;
    } else {
      // Default: show queue icon
      $send.classList.remove('btw'); $send.classList.add('queue-mode');
      $send.innerHTML = _ICON_QUEUE_SEND;
    }
  } else {
    $send.classList.add('abort'); $send.classList.remove('btw'); $send.classList.remove('queue-mode');
    $send.innerHTML = _ICON_STOP;
  }
}

function finishTab(tab, skipNotif) {
  const wasRunning = tab.running;
  // Turn end is the primary snapshot boundary (appends only mark dirty)
  if (tab.sessionId && tab._snapshotDirty) flushSessionSnapshotSave(tab);
  hideThinking(tab); setRunning(tab, false); tab._wasRunning = false; tab.currentMsgEl = null; tab.currentMsgId = null; tab.pendingAskToolUseId = null; tab.pendingAskRequestId = null; tab.pendingAskBufferedAnswer = null; tab.askRenderedViaControl = false; tab.sendStartedAt = null; tab._planContentCaptured = false; if (tab._stream?.mdTimer) clearTimeout(tab._stream.mdTimer); tab._stream = null;
  tab.currentActivity = null;
  updatePillRunning(tab); // (its question went with the turn)
  if (tab === activeTab()) { try { renderStatusline(tab); } catch {} }
  if (tab.compacting) { tab.compacting = false; if (tab === activeTab()) _setCompactingUI(false); }
  tab._compactSentAt = 0; // a Compact the user started ends here too (cp-compose.js)
  _compactQueue.ended(tab); // prompts queued behind it are moved from here should no `done` follow
  saveTabs();
  if (wasRunning && !skipNotif) notify('panel', NOTIF_TYPE.DONE, tab.label || 'Claude Code', { tabId: tab.id });
}

// ── Info card renderer — for slash command output, hook events, and diagnostics ──
function appendInfoCard(tab, { title = '', kind = 'info', body = '', html = null } = {}) {
  const $msgs = tab?.messagesEl;
  if (!$msgs) return null;
  const el = document.createElement('div');
  el.className = 'msg msg-info-card cp-info-' + classToken(kind);
  const inner = document.createElement('div');
  inner.className = 'cp-info-body';
  if (title) {
    const h = document.createElement('div');
    h.className = 'cp-info-title';
    h.textContent = title;
    inner.appendChild(h);
  }
  const content = document.createElement('div');
  content.className = 'cp-info-content';
  if (html) content.innerHTML = html;
  else content.textContent = body;
  inner.appendChild(content);
  el.appendChild(inner);
  $msgs.appendChild(el);
  if (tab === activeTab()) scrollEnd();
  return el;
}

// Commands the CLI executes natively under the SDK engine — the panel sends the
// raw "/cmd args" text through and the CLI's real implementation answers.
// Local-only UX commands (clear, model, resume, rename, cost, theme, view, btw,
// plan, help, memory, config, login, logout, compact*) stay client-handled.
// (*compact keeps its dedicated WS path for the compacting UI.)
// (/status is answered here from the session's own init message: model, CLI
// version, credential, MCP servers, plugins and their load errors.)
// (/permissions is answered here too: the mode, the rules granted from cards in
// this tab, and the rules in the settings files.)
// (/agents and /plugin list what the session itself reported; /add-dir changes
// the tab's session settings.)
// (/context and /mcp ask the live session through the bridge when it can
// answer.)
// Which of the two answers a typed command is decided by slashCommandRoute()
// in cp/cp-events.js: a command whose local handler needs bridge support the
// connected server does not advertise goes to the CLI, as it did before.

// Ask the tab's live session something (context usage, plan usage, MCP status,
// a rewind preview). Resolves with the data, rejects with a message for the user.
let _sessionRequestSeq = 0;
function _sessionRequest(tab, what, args = {}) {
  return new Promise((resolve, reject) => {
    if (!hasCapability(tab, 'session_requests')) { reject(new Error('This needs a newer SynaBun server: restart it to enable it.')); return; }
    if (tab.ws?.readyState !== WebSocket.OPEN) { reject(new Error('Not connected.')); return; }
    const id = `sr-${Date.now().toString(36)}-${++_sessionRequestSeq}`;
    tab._sessionRequests = tab._sessionRequests || new Map();
    const timer = setTimeout(() => { if (tab._sessionRequests.delete(id)) reject(new Error('The session did not answer in time.')); }, 30_000);
    tab._sessionRequests.set(id, { resolve, reject, timer });
    _sendControl(tab, { type: 'session_request', id, what, args });
  });
}

const _infoRows = (rows) => rows.map(([k, v, tone]) => `<div class="cp-info-row"><span class="cp-doctor-k">${esc(k)}</span><span class="cp-doctor-v${tone ? ` cp-info-${classToken(tone)}` : ''}">${esc(v)}</span></div>`).join('');

// /context from the CLI's own accounting. The summary is free; the full
// breakdown costs token-count calls, so it is fetched only on request.
function _showContextUsage(tab, detail = 'summary') {
  _sessionRequest(tab, 'context_usage', { detail }).then((data) => {
    const view = contextCard(data);
    let html = `<div class="cp-info-row"><b>${esc(view.headline)}</b></div>${_infoRows(view.rows)}`;
    for (const note of view.notes) html += `<div class="cp-info-row muted">${esc(note)}</div>`;
    for (const section of view.sections) html += `<div class="cp-help-section-label">${esc(section.label)}</div>${_infoRows(section.rows.map(r => [r[0], r[1], '']))}`;
    const card = appendInfoCard(tab, { title: detail === 'full' ? 'Context (full count)' : 'Context', kind: 'info', html });
    if (card && detail !== 'full') {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cp-engine-retry';
      btn.textContent = 'Count exactly (uses tokens)';
      btn.addEventListener('click', () => { btn.disabled = true; _showContextUsage(tab, 'full'); });
      card.querySelector('.cp-info-body')?.appendChild(btn);
    }
  }).catch((err) => {
    // No live session, or an older server: what the panel measured itself.
    const u = tab.usage || {};
    const total = (Number(u.inputTokens) || 0) + (Number(u.cacheRead) || 0) + (Number(u.cacheWrite) || 0);
    const cw = _contextWindowFor(tab);
    appendInfoCard(tab, { title: 'Context', kind: 'info', html: `<div class="cp-info-row"><b>${total.toLocaleString()}</b> / ${cw.toLocaleString()} tokens (${Math.min(100, Math.round((total / cw) * 100))}%), as measured from the last reply</div><div class="cp-info-row muted">${esc(err.message)}</div>` });
  });
}

function _showUsage(tab) {
  _sessionRequest(tab, 'usage').then((data) => {
    const view = usageCard(data);
    let html = `<div class="cp-help-section-label">This session</div>${view.session.length ? _infoRows(view.session) : '<div class="cp-info-row muted">Nothing spent yet.</div>'}`;
    html += `<div class="cp-help-section-label">Plan limits${view.plan ? ` (${esc(view.plan)})` : ''}</div>`;
    html += view.limits.length ? _infoRows(view.limits) : `<div class="cp-info-row muted">${esc(view.limitsNote || 'No limit data.')}</div>`;
    appendInfoCard(tab, { title: 'Usage', kind: 'info', html });
  }).catch(err => appendInfoCard(tab, { title: 'Usage', kind: 'info', body: err.message }));
}

// ── Claude accounts ──
// Every account and its state come from the server (lib/claude-accounts.js
// describe(): its mode, whether it is signed in, its identity: an email or a
// masked key, never a key); account-view.js decides the words. One list for
// every tab, and one place to choose and manage accounts: the account menu in
// the header (account-menu.js, the same component as the Codex panel's).
// /account, /login and the sign-in screen's "Other accounts…" open it.
// `claude:accounts-changed` (any window, any surface) reloads the list.
// A conversation belongs to the account it started under (its transcript lives
// in that account's config directory): a tab with one opens another account in
// a new chat, and the tab's own account changes only before its first message.
let _claudeAccountRows = null;
let _claudeAccountsLoad = null;
let _claudeAccountsError = '';
let _accountMenu = null;
function _loadClaudeAccounts({ force = false, refresh = false } = {}) {
  if (!force && !refresh && _claudeAccountRows) return Promise.resolve(_claudeAccountRows);
  if (_claudeAccountsLoad && !refresh) return _claudeAccountsLoad;
  const load = fetch(`/api/claude/accounts${refresh ? '?refresh=true' : ''}`, { cache: 'no-store' })
    .then(r => r.ok ? r.json() : Promise.reject(new Error(accountText('readFailed'))))
    .then((d) => {
      _claudeAccountRows = Array.isArray(d?.accounts) ? d.accounts : [];
      _claudeAccountsError = '';
      _claudeAccountsChanged();
      return _claudeAccountRows;
    })
    .catch((error) => { _claudeAccountsError = accountText('readFailed'); _claudeAccountsChanged(); throw error; })
    .finally(() => { if (_claudeAccountsLoad === load) _claudeAccountsLoad = null; });
  _claudeAccountsLoad = load;
  return load;
}
function _claudeAccountRow(id) {
  return (_claudeAccountRows || []).find(row => row.id === serverAccountId(id)) || null;
}
function _claudeAccountsChanged() {
  _renderAccountMenu();
}

// The header account menu: the active tab's account and what it runs on, every account, and their
// management (add, sign in with Claude, an API key, the "Uses" switch, sign out, rename, remove).
function _mountAccountMenu() {
  if (_accountMenu || !_panel) return _accountMenu;
  const actions = _panel.querySelector('.cp-header-actions');
  if (!actions) return null;
  const path = id => `/api/claude/accounts/${encodeURIComponent(id)}`;
  _accountMenu = mountAccountMenu({
    provider: 'claude', container: actions, before: actions.firstChild, layer: () => _panel,
    read: () => {
      const tab = activeTab();
      return {
        rows: _claudeAccountRows || [], currentId: tab?.accountId || '', hasConversation: !!tab?.sessionId,
        available: !!tab && hasCapability(tab, 'accounts') && !tab.automationActive,
        busy: !!(tab?.running || tab?.automationActive), loading: !_claudeAccountRows, error: _claudeAccountsError,
      };
    },
    actions: {
      load: ({ refresh }) => _loadClaudeAccounts({ force: true, refresh }),
      pick: (id) => { const tab = activeTab(); if (tab) _pickAccount(tab, id); },
      add: async () => (await _claudeAuthRequest('/api/claude/accounts', { method: 'POST', body: '{}' })).account,
      signIn: (id) => startProviderTerminalLogin('claude', id, `Claude sign-in · ${_claudeAccountRow(id)?.label || id}`),
      saveKey: (id, key) => providerApiKeyRequest('claude', id, key),
      setMode: (id, mode) => _claudeAuthRequest(path(id), { method: 'PATCH', body: JSON.stringify({ mode }) }),
      signOut: (id, credential) => _claudeAuthRequest(`${path(id)}/auth/logout`, { method: 'POST', body: JSON.stringify({ credential }) }),
      rename: (id, label) => _claudeAuthRequest(path(id), { method: 'PATCH', body: JSON.stringify({ label }) }),
      remove: (id) => _claudeAuthRequest(path(id), { method: 'DELETE' }),
    },
  });
  return _accountMenu;
}
function _renderAccountMenu() {
  if (!_accountMenu) return;
  const tab = activeTab();
  if (tab && hasCapability(tab, 'accounts') && !_claudeAccountRows && !_claudeAccountsLoad) _loadClaudeAccounts().catch(() => {});
  _accountMenu.render();
}

// Pick an account for a tab: now when it has no conversation yet, else in a new chat (a new tab).
function _pickAccount(tab, id) {
  const rows = _claudeAccountRows || [];
  const plan = accountSwitchPlan({ rows, currentId: tab.accountId || '', targetId: id, hasConversation: !!tab.sessionId });
  const target = _claudeAccountRow(id);
  if (plan.effect === 'missing' || plan.effect === 'same') { appendStatus(tab, plan.message); return; }
  if (plan.effect === 'next-chat') {
    if (_tabs.length >= MAX_TABS) { appendStatus(tab, `${plan.message} ${accountText('tooManyTabs')}`); return; }
    const fresh = createTab(null, 'New chat');
    fresh.accountId = tabAccountId(id);
    _ensureClaudeTerminalAuth(fresh);
    saveTabs();
    if (fresh === activeTab()) _renderAccountMenu();
    appendStatus(fresh, accountText('newChatUnder', { label: target ? accountName(target) : id }));
    return;
  }
  tab.accountId = tabAccountId(id);
  _ensureClaudeTerminalAuth(tab);
  saveTabs();
  if (tab === activeTab()) { renderStatusline(tab); _renderAccountMenu(); }
  appendStatus(tab, plan.message);
}

// /account (and /login, and the sign-in screen's "Other accounts…"): the header account menu.
// `/account <name>` picks that account at once; `manage` opens one account's management.
function _showAccounts(tab, wanted = '', { manage = '' } = {}) {
  if (!hasCapability(tab, 'accounts')) { appendStatus(tab, accountText('needsServer')); return; }
  if (wanted) {
    _loadClaudeAccounts({ force: true }).then((accounts) => {
      const w = wanted.trim().toLowerCase();
      const match = accounts.find(a => a.id.toLowerCase() === w || String(a.label || '').toLowerCase() === w || String(a.subscription?.email || '').toLowerCase() === w);
      if (!match) { appendStatus(tab, `No account "${wanted}". Use /account to list them.`); return; }
      _pickAccount(tab, match.id);
    }).catch(() => appendStatus(tab, accountText('readFailed')));
    return;
  }
  if (tab !== activeTab()) return;
  _mountAccountMenu()?.open(manage ? { manage } : {});
}

async function _claudeAuthRequest(url, options = {}) {
  const response = await fetch(url, { ...options, cache: 'no-store', headers: { 'Content-Type': 'application/json' } });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.error) throw new Error(data.error || 'Claude authentication request failed.');
  return data;
}

function _ensureClaudeTerminalAuth(tab) {
  const accountId = tab.accountId || 'default';
  if (tab.closed || !tab.messagesEl) return;
  if (tab.terminalAuthView && tab.terminalAuthAccount === accountId) { void tab.terminalAuthView.refresh(); return; }
  tab.terminalAuthView?.dispose();
  tab.terminalAuthAccount = accountId;
  const named = accountId !== 'default' ? _claudeAccountRow(accountId) : null;
  tab.terminalAuthView = mountProviderTerminalAuth({
    host: tab.messagesEl, provider: 'claude', accountId, logo: CLAUDE_ICON,
    ...(named ? { message: `Sign in to Claude to use ${named.label}.` } : {}),
    // Another account (or a new one) is one click away from the sign-in screen: the header account menu.
    moreAction: { label: accountText('otherAccounts'), run: () => _showAccounts(tab) },
    isCurrent: () => !tab.closed && (tab.accountId || 'default') === accountId,
    readAccount: async () => {
      const account = (await _claudeAuthRequest(`/api/claude/accounts/${encodeURIComponent(accountId)}/auth?refresh=true`)).account;
      if (!tab.closed && (tab.accountId || 'default') === accountId) tab.accountInfo = account;
      return account;
    },
    onSignedIn: () => { _loadClaudeAccounts({ force: true }).catch(() => {}); },
  });
}

// /mcp: every server of the session with its state, and what can be done about it.
function _showMcp(tab, servers = null) {
  const render = (list, { live = true } = {}) => {
    tab.messagesEl?.querySelectorAll('.cp-mcp-card').forEach(n => n.remove());
    // Reconnect / Disable / Enable act on a live session through the bridge:
    // without one (or on a server that was not restarted) they are not offered.
    const rows = mcpRows(list, { controls: live });
    const html = rows.length ? rows.map(r => `<div class="cp-task-row" data-server="${esc(r.name)}">
        <div class="cp-task-head"><span class="cp-task-title">${esc(r.name)}</span><span class="cp-chip cp-chip-${classToken(r.tone === 'muted' ? '' : r.tone)}">${esc(r.status)}</span>
          ${r.canReconnect ? '<button type="button" class="cp-engine-retry" data-mcp="reconnect">Reconnect</button>' : ''}
          ${r.canDisable ? '<button type="button" class="cp-engine-retry" data-mcp="disable">Disable</button>' : ''}
          ${r.canEnable ? '<button type="button" class="cp-engine-retry" data-mcp="enable">Enable</button>' : ''}</div>
        ${r.detail ? `<div class="cp-task-stats">${esc(r.detail)}</div>` : ''}${r.error ? `<div class="cp-task-line cp-info-warn">${esc(r.error)}</div>` : ''}</div>`).join('')
      : '<div class="cp-info-row muted">This session has no MCP servers.</div>';
    const whyHtml = live ? '' : `<div class="cp-info-row muted">${hasCapability(tab, 'session_requests') ? 'Reconnect, disable and enable are available while the session is running.' : 'Reconnect, disable and enable need the SynaBun server restart.'}</div>`;
    const card = appendInfoCard(tab, { title: 'MCP servers', kind: 'info', html: html + whyHtml });
    if (!card) return;
    card.classList.add('cp-mcp-card');
    card.querySelectorAll('[data-mcp]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const serverName = btn.closest('[data-server]')?.dataset.server || '';
        const action = btn.dataset.mcp;
        card.querySelectorAll('button').forEach(b => { b.disabled = true; });
        const req = action === 'reconnect'
          ? _sessionRequest(tab, 'mcp_reconnect', { serverName })
          : _sessionRequest(tab, 'mcp_toggle', { serverName, enabled: action === 'enable' });
        req.then(d => _showMcp(tab, d.servers)).catch((err) => { appendStatus(tab, `${serverName}: ${err.message}`); _showMcp(tab); });
      });
    });
    _decorateMcpCard(tab, card, { live });
  };
  if (servers) { render(servers); return; }
  _sessionRequest(tab, 'mcp_status').then(d => render(d.servers)).catch((err) => {
    // No live session yet: the servers the last init reported, without controls.
    const known = (tab.mcpServers || []).map(sv => ({ name: sv.name, status: sv.status, scope: sv.source || '' }));
    if (known.length || hasCapability(tab, 'session_settings_v2')) render(known, { live: false });
    else appendInfoCard(tab, { title: 'MCP servers', kind: 'info', body: err.message });
  });
}

// What the /mcp card adds on a server that supports it: per server, whether its
// calls always prompt (live session only), and the tab's own remote servers,
// which can be changed without restarting the session.
function _decorateMcpCard(tab, card, { live }) {
  const content = card.querySelector('.cp-info-content');
  if (!content) return;
  if (live && hasCapability(tab, 'mcp_dynamic')) {
    tab._mcpModes = tab._mcpModes || {};
    card.querySelectorAll('[data-server]').forEach((row) => {
      const serverName = row.dataset.server || '';
      const head = row.querySelector('.cp-task-head');
      if (!serverName || !head) return;
      const select = document.createElement('select');
      select.className = 'cp-elicit-input cp-mcp-mode';
      select.title = 'Whether calls to this server ask for permission in this session';
      for (const [value, label] of [['', 'Prompts: session mode'], ['default', 'Prompts: always ask'], ['auto', 'Prompts: auto mode decides']]) {
        const opt = document.createElement('option');
        opt.value = value;
        opt.textContent = label;
        select.appendChild(opt);
      }
      select.value = tab._mcpModes[serverName] || '';
      select.addEventListener('change', () => {
        const mode = select.value || null;
        _sessionRequest(tab, 'mcp_permission_mode', { serverName, mode })
          .then((d) => { tab._mcpModes[serverName] = d.mode || ''; if (d.warning) appendStatus(tab, `${serverName}: ${d.warning}`); })
          .catch((err) => { select.value = tab._mcpModes[serverName] || ''; appendStatus(tab, `${serverName}: ${err.message}`); });
      });
      head.appendChild(select);
    });
  }
  if (!hasCapability(tab, 'session_settings_v2')) return;
  const label = document.createElement('div');
  label.className = 'cp-help-section-label';
  label.textContent = 'Servers of this tab';
  const area = document.createElement('textarea');
  area.className = 'cp-elicit-input';
  area.rows = 2;
  area.placeholder = 'name https://host/mcp [sse] [always] [timeout=60]';
  area.value = formatMcpServerLines(normalizeSession(tab.session).mcpServers);
  const hint = document.createElement('div');
  hint.className = 'cp-info-row muted';
  hint.textContent = 'Remote servers only (http or sse), one per line. A server that needs a command line or a token belongs in your Claude Code settings.';
  const problems = document.createElement('div');
  problems.className = 'cp-elicit-error';
  problems.hidden = true;
  const apply = document.createElement('button');
  apply.type = 'button';
  apply.className = 'cp-engine-retry';
  apply.textContent = live && hasCapability(tab, 'mcp_dynamic') ? 'Apply now' : 'Save';
  apply.addEventListener('click', () => {
    const parsed = parseMcpServerLines(area.value);
    if (parsed.errors.length) { problems.textContent = parsed.errors.join('\n'); problems.hidden = false; return; }
    problems.hidden = true;
    if (!(live && hasCapability(tab, 'mcp_dynamic'))) { _patchSession(tab, { mcpServers: parsed.servers }, 'MCP servers of this tab saved.'); return; }
    apply.disabled = true;
    _sessionRequest(tab, 'mcp_set_servers', { servers: parsed.servers }).then((d) => {
      // The live session has them: keep the tab's settings in step, so the next
      // message does not restart the session over the same change.
      tab.session = normalizeSession({ ...normalizeSession(tab.session), mcpServers: d.applied || parsed.servers });
      saveTabs();
      const said = [d.added?.length ? `added ${d.added.join(', ')}` : '', d.removed?.length ? `removed ${d.removed.join(', ')}` : ''].filter(Boolean).join('; ');
      appendStatus(tab, `MCP servers of this tab updated${said ? `: ${said}` : ''}.`);
      for (const note of d.notes || []) appendWarn(tab, note);
      for (const [name, error] of Object.entries(d.errors || {})) appendWarn(tab, `${name} could not connect: ${error}`);
      _showMcp(tab, d.servers);
    }).catch((err) => { apply.disabled = false; appendStatus(tab, `Could not change the MCP servers: ${err.message}`); });
  });
  content.append(label, area, hint, problems, apply);
}

// The /permissions card: the mode, what "Always" granted in this session, and
// the rules of the three settings files, each with a Remove (two clicks).
// `rules` is undefined on a server that predates the rules endpoint.
function _renderPermissionsCard(tab, headHtml, row, rules, projectPath) {
  let html = headHtml;
  // The settings ask for a mode the session did not get: said here, as in the mode control's tooltip.
  const unmet = settingsModeNote(controlFacts(tab, { settingsPick: hasCapability(tab, 'permission_modes_v2'), ..._modeBridge(tab) }), _noteSettingsAsk(tab, rules));
  if (unmet) html += row('Settings', unmet, 'warn');
  // A tab under a named Claude account: the user-scope rules are that account's
  // (the server reads and edits its settings file when it advertises
  // `account_settings`; without that nothing is shown as this account's).
  const namedAccount = !!tab.accountId && tab.accountId !== 'default';
  const accountReady = !namedAccount || hasCapability(tab, 'account_settings');
  const granted = (tab.grantedRules || []).map(grantedRuleLine).filter(Boolean);
  const canForget = hasCapability(tab, 'permission_rules') && hasSessionRules(tab.grantedRules);
  html += '<div class="cp-help-section-label">Granted from this tab</div>';
  html += granted.length ? granted.map(g => `<div class="cp-info-row">${esc(g)}</div>`).join('') : '<div class="cp-info-row muted">Nothing yet. "Always" on a permission card adds a rule here.</div>';
  if (canForget) html += '<div class="cp-info-row"><button type="button" class="cp-engine-retry" data-forget-session>Forget this session\'s rules</button><span class="muted"> Restarts the session; the conversation is kept.</span></div>';
  const canEdit = hasCapability(tab, 'permission_rules_edit');
  // Remove edits a file: for a named account's user scope, only one the server
  // says it can write (never a link to a file SynaBun does not manage).
  const canRemove = (scope) => canEdit && accountReady && !(scope === 'user' && namedAccount && rules?.user?.editable === false);
  const sections = permissionRuleSections(rules);
  for (const s of sections) {
    html += `<div class="cp-help-section-label">${esc(s.title)}</div>`;
    if (s.scope === 'user' && namedAccount && rules?.user?.shared) html += '<div class="cp-info-row muted">This file is shared with the default account: removing a rule here removes it for both.</div>';
    if (s.scope === 'user' && namedAccount && rules?.user?.editable === false) html += '<div class="cp-info-row muted">This account\'s settings file is a link to a file SynaBun does not manage: change it there.</div>';
    if (s.error) { html += row('Settings file', s.error, 'warn'); continue; }
    if (s.defaultMode) html += row('Default mode', MODE_LABELS[s.defaultMode] || s.defaultMode);
    html += s.items.map(it => `<div class="cp-info-row cp-rule-row" data-scope="${esc(s.scope)}" data-list="${esc(it.list)}" data-rule="${esc(it.rule)}"><span class="cp-doctor-k">${esc(it.label)}</span><span class="cp-doctor-v">${esc(it.rule)}</span>${canRemove(s.scope) ? '<button type="button" class="cp-engine-retry" data-remove-rule>Remove</button>' : ''}</div>`).join('');
    if (s.more) html += `<div class="cp-info-row muted">+${Number(s.more) || 0} more in the file.</div>`;
    if (!s.defaultMode && !s.items.length) html += '<div class="cp-info-row muted">No rules.</div>';
  }
  if (!accountReady) html += '<div class="cp-info-row muted">This tab runs under another Claude account. Its rules in the settings files show after the SynaBun server restarts.</div>';
  else if (rules === undefined) html += '<div class="cp-info-row muted">The rules in the settings files show after the SynaBun server restarts.</div>';
  const card = appendInfoCard(tab, { title: 'Permissions', kind: 'info', html });
  if (!card) return;
  const forgetBtn = card.querySelector('[data-forget-session]');
  forgetBtn?.addEventListener('click', () => {
    // Forgetting ends the CLI process, and with it what runs there without a
    // turn: background tasks and scheduled wake-ups. That is said first, and
    // done on a second click. The bridge asks the same for work this page does
    // not know of (`confirm_required`).
    const atRisk = () => workEndedByRestart({ tasks: tab.tasks, live: tab.backgroundWork, crons: tab.sessionCrons }).sentence;
    const arm = (sentence) => {
      forgetBtn.dataset.armed = '1';
      forgetBtn.disabled = false;
      forgetBtn.textContent = 'End them and forget the rules';
      const note = forgetBtn.nextElementSibling;
      if (note) note.textContent = ` ${sentence} The conversation is kept.`;
    };
    const confirmed = forgetBtn.dataset.armed === '1';
    if (!confirmed) { const sentence = atRisk(); if (sentence) { arm(sentence); return; } }
    forgetBtn.disabled = true;
    (confirmed ? _sessionRequest(tab, 'forget_session_rules', { confirm: true }) : _sessionRequest(tab, 'forget_session_rules'))
      .then((d) => { tab.grantedRules = Array.isArray(d?.granted) ? d.granted : []; appendStatus(tab, d?.restarted ? 'Session rules forgotten. The session restarts with the next message; the conversation is kept.' : 'Session rules forgotten.'); card.remove(); })
      .catch((err) => {
        if (err.code === 'confirm_required' && !confirmed) { arm(workEndedByRestart({ live: err.data?.backgroundTasks, crons: err.data?.wakeups }).sentence || err.message); return; }
        appendStatus(tab, `Could not forget the session rules: ${err.message}`);
        forgetBtn.disabled = false;
      });
  });
  card.querySelectorAll('[data-remove-rule]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const line = btn.closest('.cp-rule-row');
      if (!line) return;
      // Removing a deny or ask rule loosens what Claude may do: ask twice.
      if (btn.dataset.armed !== '1') {
        btn.dataset.armed = '1';
        btn.textContent = 'Remove?';
        setTimeout(() => { if (btn.isConnected && btn.dataset.armed === '1') { btn.dataset.armed = ''; btn.textContent = 'Remove'; } }, 4000);
        return;
      }
      btn.disabled = true;
      fetch('/api/claude-code/permission-rules', {
        method: 'DELETE', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ scope: line.dataset.scope, list: line.dataset.list, rule: line.dataset.rule, project: projectPath, ...(namedAccount ? { account: tab.accountId } : {}) }),
      }).then(r => r.json().then(d => ({ ok: r.ok && d?.ok !== false, d }))).then(({ ok, d }) => {
        if (!ok) throw new Error(d?.error || 'the server refused');
        line.remove();
        appendStatus(tab, d.removed ? 'Rule removed from the settings file. Claude Code picks the change up by itself.' : 'That rule was already gone.');
      }).catch((err) => { btn.disabled = false; btn.dataset.armed = ''; btn.textContent = 'Remove'; appendStatus(tab, `Could not remove the rule: ${err.message}`); });
    });
  });
}

// ── Slash command router ──
// Returns true if handled (caller should short-circuit and not send to Claude).
function runSlashCommand(tab, raw) {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('/')) return false;
  const space = trimmed.indexOf(' ');
  const cmd = (space === -1 ? trimmed.slice(1) : trimmed.slice(1, space)).toLowerCase();
  const args = space === -1 ? '' : trimmed.slice(space + 1).trim();
  const spec = SLASH_COMMANDS.find(c => c.name === cmd);
  // Fall through (return false) so the command is sent as a prompt and the CLI
  // runs its own implementation: its native commands, anything the panel does
  // not know, and a local handler the connected server cannot back yet.
  if (slashCommandRoute(cmd, spec, { has: (name) => hasCapability(tab, name) }) === 'cli') return false;
  const $input = _panel?.querySelector('#cp-input');

  const clearInput = () => { if ($input) { $input.value = ''; autoResize(); } };

  switch (cmd) {
    case 'help': {
      clearInput();
      // Commands whose handler needs bridge support the server does not
      // advertise are not listed as available: one line names them.
      const { available, locked } = splitCommandsByCapability(SLASH_COMMANDS, (name) => hasCapability(tab, name));
      const rowsHtml = available
        .map(c => `<div class="cp-help-row"><span class="cp-help-cmd">/${esc(c.name)}</span><span class="cp-help-desc">${esc(c.desc)}</span></div>`)
        .join('')
        + (locked.length ? `<div class="cp-info-row muted">Available after the SynaBun server restart: ${esc(locked.map(c => `/${c.name}`).join(', '))}</div>` : '');
      const keysHtml = [
        ['Enter', 'Send message'],
        ['Shift+Enter', 'New line (while idle) — /btw interrupt (while running)'],
        ['Shift+Tab', 'Toggle plan mode'],
        ['Esc', 'Abort current response'],
        ['Esc Esc', 'Undo last exchange (visual)'],
        ['Ctrl+L', 'Clear messages'],
        ['Ctrl+O', 'Cycle view: normal → transcript → focus'],
        ['Ctrl+T', 'Toggle TODO panel'],
        ['Ctrl+R', 'Reverse-search prompt history'],
        ['Up / Down', 'Navigate prompt history (empty input)'],
        ['Tab', 'Accept slash-hint / autocomplete'],
        ['@file', 'Reference a file from project'],
        ['!cmd', 'Run command in Bash and include output'],
      ].map(([k, d]) => `<div class="cp-help-row"><span class="cp-help-cmd">${esc(k)}</span><span class="cp-help-desc">${esc(d)}</span></div>`).join('');
      appendInfoCard(tab, { title: 'Commands & Keybinds', kind: 'help', html: `<div class="cp-help-section-label">Slash commands</div>${rowsHtml}<div class="cp-help-section-label">Keybinds</div>${keysHtml}` });
      return true;
    }
    case 'clear': { clearInput(); if (tab.messagesEl) tab.messagesEl.innerHTML = ''; _paintTemporary(tab); return true; }
    case 'compact': {
      clearInput();
      if (tab.running) { appendStatus(tab, 'Cannot compact while Claude is processing.'); return true; }
      if (compactHolds(tab)) return true; // a Compact is already under way: a second one does nothing
      if (tab.ws?.readyState === WebSocket.OPEN) {
        tab.compacting = true;
        tab._compactSentAt = Date.now();
        _setCompactingUI(true);
        _sendControl(tab, { type: 'compact' });
        _compactQueue.watch(tab); // prompts already in the queue wait for it too
        appendStatus(tab, 'Compacting context...');
      }
      return true;
    }
    case 'model': {
      clearInput();
      const $model = _panel?.querySelector('#cp-model');
      if ($model) { $model.click(); $model.querySelector('.cp-dd-menu')?.classList.add('open'); }
      return true;
    }
    case 'resume': {
      clearInput();
      if (temporaryBlocks(tab, 'resume')) appendStatus(tab, temporaryBlocks(tab, 'resume'));
      const $sessBtn = _panel?.querySelector('#cp-session-btn');
      const $sessMenu = _panel?.querySelector('#cp-session-menu');
      if ($sessMenu) { $sessMenu.classList.add('open'); renderSessionMenu(); }
      else if ($sessBtn) $sessBtn.click();
      return true;
    }
    case 'rename': {
      clearInput();
      const $sessLabel = _panel?.querySelector('.cp-session-label');
      renameSession(tab.sessionId || null, $sessLabel?.textContent || tab.label || '');
      return true;
    }
    case 'agents': {
      clearInput();
      // The agents this session can actually spawn, as it reported them.
      const info = _sessionInfoFor(tab);
      const agents = Array.isArray(info.agents) && info.agents.length
        ? info.agents
        : (tab.init?.agents || []).map(name => ({ name, description: '' }));
      const current = normalizeSession(tab.session).agent;
      const rowsHtml = agents.map(a => `<div class="cp-help-row"><span class="cp-help-cmd">${esc(a.name)}${a.name === current ? ' ✓' : ''}</span><span class="cp-help-desc">${esc(a.description || '')}${a.model ? ` · ${esc(a.model)}` : ''}</span></div>`).join('');
      const html = agents.length
        ? `${rowsHtml}<div class="cp-info-row muted">Claude spawns these through the Agent tool. ${hasCapability(tab, 'session_settings') ? 'To run this tab as one of them, set "Run as agent" in <code>/session</code>. ' : ''}Custom agents live in <code>.claude/agents/</code> or <code>~/.claude/agents/</code>.</div>`
        : '<div class="cp-info-row muted">The list appears once this tab has started a session.</div>';
      appendInfoCard(tab, { title: 'Subagents', kind: 'info', html });
      return true;
    }
    case 'mcp': { clearInput(); _showMcp(tab); return true; }
    case 'usage': {
      // Without a bridge that answers it, the CLI's own /usage runs (its output is shown).
      if (!hasCapability(tab, 'session_requests')) return false;
      clearInput(); _showUsage(tab); return true;
    }
    case 'memory': {
      clearInput();
      emit('memory:open');
      appendStatus(tab, 'Opening memory editor…');
      return true;
    }
    case 'init': {
      clearInput();
      if ($input) $input.value = 'Please analyze this codebase and create a CLAUDE.md file with the architecture, key patterns, and build/test commands. Keep it concise (≤200 lines).';
      send();
      return true;
    }
    case 'doctor': {
      clearInput();
      const wsOk = tab.ws && tab.ws.readyState === WebSocket.OPEN;
      const proj = tab.project || '(none)';
      const model = _getModelId() || '(default)';
      const effort = _effortWord();
      const ctxw = _contextWindowFor(tab);
      const rows = [
        ['WebSocket', wsOk ? 'connected' : 'disconnected', wsOk ? 'ok' : 'warn'],
        ['Project', proj, proj === '(none)' ? 'warn' : 'ok'],
        ['Model', model, 'ok'],
        ['Thinking effort', effort, 'ok'],
        ['Context window', `${ctxw.toLocaleString()} tokens`, 'ok'],
        ['Plan mode', tab.planMode ? 'on' : 'off', 'ok'],
        ['Queue', String(tab.queue?.length || 0), 'ok'],
        ['Running', tab.running ? 'yes' : 'no', 'ok'],
      ];
      const html = rows.map(([k, v, s]) => `<div class="cp-info-row"><span class="cp-doctor-k">${esc(k)}</span><span class="cp-doctor-v cp-info-${classToken(s)}">${esc(v)}</span></div>`).join('');
      appendInfoCard(tab, { title: 'Doctor', kind: 'doctor', html });
      return true;
    }
    case 'context': { clearInput(); _showContextUsage(tab); return true; }
    case 'config': { clearInput(); emit('settings:open'); appendStatus(tab, 'Opening settings…'); return true; }
    case 'permissions': {
      clearInput();
      const row = (k, v, tone = '') => `<div class="cp-info-row"><span class="cp-doctor-k">${esc(k)}</span><span class="cp-doctor-v${tone ? ` cp-info-${classToken(tone)}` : ''}">${esc(v)}</span></div>`;
      // The tab's own mode, or that it follows the settings; and that its session may still be in Bypass.
      const facts = controlFacts(tab, { settingsPick: hasCapability(tab, 'permission_modes_v2'), ..._modeBridge(tab) });
      const mode = facts.mode;
      const modeText = `${MODE_LABELS[mode] || mode}: ${MODE_HINTS[mode] || ''}`;
      let html = row('Mode', facts.follows ? `From your Claude Code settings (this tab has no pick)${facts.known ? `. ${modeText}` : ''}` : modeText, mode === BYPASS_MODE && (facts.known || !facts.follows) ? 'warn' : '');
      if (facts.leaving) html += row('Session', 'May be in Bypass: its switch to another mode is not confirmed by Claude Code yet, so tools can still run without asking', 'warn');
      if (facts.waiting) html += row('Bypass', 'Unavailable until the SynaBun server restarts: this tab\'s Bypass pick waits for it, and until then the tab runs in Default', 'warn');
      // An automation run shown here has its own mode: said as the run's, never as this tab's.
      if (tab.automationActive && tab.runMode) html += row('Automation run', `${MODE_LABELS[tab.runMode] || tab.runMode}: the run's own mode. This tab's mode applies to what you send after it.`, tab.runMode === BYPASS_MODE ? 'warn' : '');
      if (_autoAcceptAll) html += row('Auto-approve', 'On: permission requests are answered Allow without a card, in every tab', 'warn');
      if (tab.toolPolicy && tab.toolPolicy !== 'full') html += row('Tools', TOOL_POLICIES[tab.toolPolicy]?.hint || tab.toolPolicy, 'warn');
      const projectPath = ddGetValue(_panel?.querySelector('#cp-project')) || '';
      // The bridge keeps the session's own record (it survives a page reload);
      // an older server leaves this tab with what it noted itself.
      const record = hasCapability(tab, 'permission_rules')
        ? _sessionRequest(tab, 'permission_rules').then((d) => { if (Array.isArray(d?.granted)) tab.grantedRules = d.granted; }).catch(() => {})
        : Promise.resolve();
      // A tab under a named Claude account asks for that account's rules. A
      // server that cannot answer for an account (not restarted) is not asked:
      // it would return the default account's.
      const named = !!tab.accountId && tab.accountId !== 'default';
      const ruleParams = new URLSearchParams({ project: projectPath });
      if (named) ruleParams.set('account', tab.accountId);
      const files = named && !hasCapability(tab, 'account_settings')
        ? Promise.resolve(undefined)
        : fetch(`/api/claude-code/permission-rules?${ruleParams}`).then(r => (r.ok ? r.json() : Promise.reject(new Error('unavailable')))).then(d => d?.rules || null).catch(() => undefined);
      Promise.all([record, files]).then(([, rules]) => _renderPermissionsCard(tab, html, row, rules, projectPath));
      return true;
    }
    case 'effective-settings': {
      clearInput();
      // The CLI's own merge of user, project, local and managed settings, read
      // by the server. Values that can hold a secret come back as "set".
      const projectPath = ddGetValue(_panel?.querySelector('#cp-project')) || '';
      // A tab under a named Claude account: the server answers for that account
      // or says it cannot; it is never shown the default account's as its own.
      const named = !!tab.accountId && tab.accountId !== 'default';
      if (named && !hasCapability(tab, 'account_settings')) { appendStatus(tab, 'This tab runs under another Claude account. The settings in effect for it show after the SynaBun server restarts.'); return true; }
      const params = new URLSearchParams({ project: projectPath });
      if (named) params.set('account', tab.accountId);
      fetch(`/api/claude-code/settings/resolved?${params}`).then(r => r.json()).then((d) => {
        if (!d?.ok) throw new Error(d?.error || 'unavailable');
        let html = d.rows.length
          ? d.rows.map(r => `<div class="cp-info-row" title="${esc(r.path || '')}"><span class="cp-doctor-k">${esc(r.key)}</span><span class="cp-doctor-v">${esc(r.value)}${r.source ? ` <span class="muted">· ${esc(r.source)}</span>` : ''}</span></div>`).join('')
          : '<div class="cp-info-row muted">No settings are set.</div>';
        if (d.sources.length) {
          html += '<div class="cp-help-section-label">Read from</div>';
          html += d.sources.map(s => `<div class="cp-info-row"><span class="cp-doctor-k">${esc(s.label)}</span><span class="cp-doctor-v">${esc(s.path || 'no file')} <span class="muted">· ${Number(s.keys) || 0} key${s.keys === 1 ? '' : 's'}</span></span></div>`).join('');
        }
        const overrides = sessionRows(tab.session).filter(([k]) => k === 'Settings for this tab' || k === 'Fast mode' || k === 'Output style');
        if (overrides.length) html += `<div class="cp-help-section-label">Overridden by this tab</div>${_infoRows(overrides.map(([k, v]) => [k, v, '']))}`;
        if (d.sharedUserSettings) html += '<div class="cp-info-row muted">This tab\'s Claude account shares its user settings with the default account.</div>';
        html += '<div class="cp-info-row muted">Secrets, helper commands and environment values are shown as "set". Change a tab\'s own overrides in <code>/session</code>.</div>';
        appendInfoCard(tab, { title: d.project ? 'Settings in effect for this project' : 'Settings in effect (your own)', kind: 'info', html });
      }).catch((err) => appendStatus(tab, `Could not read the settings: ${err.message}`));
      return true;
    }
    case 'tools': {
      clearInput();
      if (!hasCapability(tab, 'tool_policy')) { appendStatus(tab, 'Limiting tools needs a newer SynaBun server: restart it to enable this.'); return true; }
      const id = toolPolicyId(args);
      if (!args) {
        const rowsHtml = Object.entries(TOOL_POLICIES).map(([k, p]) => `<div class="cp-help-row"><span class="cp-help-cmd">/tools ${esc(k)}${k === (tab.toolPolicy || 'full') ? ' ✓' : ''}</span><span class="cp-help-desc">${esc(p.hint)}</span></div>`).join('');
        appendInfoCard(tab, { title: 'Tools for this tab', kind: 'info', html: rowsHtml });
        return true;
      }
      if (!id) { appendStatus(tab, `Unknown tool policy "${args}". Use full, read-only or no-web.`); return true; }
      tab.toolPolicy = id;
      saveTabs();
      appendStatus(tab, `Tools: ${TOOL_POLICIES[id].label}. ${TOOL_POLICIES[id].hint}. Applies from the next message (the session restarts with it).`);
      return true;
    }
    case 'add-dir': {
      clearInput();
      const dir = args || prompt('Enter directory path to add to allowed file access:');
      if (!dir) return true;
      const current = normalizeSession(tab.session).additionalDirectories;
      if (current.includes(dir.trim())) { appendStatus(tab, `${dir} is already in this tab's directories.`); return true; }
      _patchSession(tab, { additionalDirectories: [...current, dir.trim()] }, `Added directory ${dir.trim()}.`);
      return true;
    }
    case 'theme': { clearInput(); emit('settings:open', { section: 'theme' }); return true; }
    case 'plugin': {
      clearInput();
      // What the session loaded (init), with versions and load errors.
      const init = tab.init;
      if (!init) { appendInfoCard(tab, { title: 'Plugins', kind: 'info', html: '<div class="cp-info-row muted">The list appears once this tab has started a session.</div>' }); return true; }
      let html = init.plugins.length
        ? init.plugins.map(p => `<div class="cp-help-row"><span class="cp-help-cmd">${esc(p.name)}</span><span class="cp-help-desc">${esc(p.version || '')}</span></div>`).join('')
        : '<div class="cp-info-row muted">No plugins loaded in this session.</div>';
      for (const e of init.pluginErrors) html += `<div class="cp-info-row"><span class="cp-doctor-k">${esc(e.plugin || 'plugin')}</span><span class="cp-doctor-v cp-info-warn">${esc(e.message || e.type)}</span></div>`;
      if (init.skills.length) html += `<div class="cp-info-row muted">${Number(init.skills.length) || 0} skill${init.skills.length === 1 ? '' : 's'} available as slash commands.</div>`;
      const hintsHtml = `${hasCapability(tab, 'reload_plugins') ? '<code>/reload-plugins</code> picks up plugins installed since the session started. ' : ''}${hasCapability(tab, 'session_settings') ? 'A local plugin directory can be loaded for this tab in <code>/session</code>.' : ''}`;
      if (hintsHtml) html += `<div class="cp-info-row muted">${hintsHtml}</div>`;
      appendInfoCard(tab, { title: 'Plugins', kind: 'info', html });
      return true;
    }
    case 'tasks': { clearInput(); _openTasks(tab); return true; }
    case 'account': { clearInput(); _showAccounts(tab, args); return true; }
    case 'reload-plugins': {
      clearInput();
      if (!hasCapability(tab, 'reload_plugins')) { appendStatus(tab, 'Reloading plugins needs a newer SynaBun server: restart it to enable this.'); return true; }
      if (tab.ws?.readyState === WebSocket.OPEN) tab.ws.send(JSON.stringify({ type: 'reload_plugins' }));
      return true;
    }
    case 'session': {
      clearInput();
      if (!hasCapability(tab, 'session_settings')) { appendStatus(tab, 'Session settings need a newer SynaBun server: restart it to enable them.'); return true; }
      const info = _sessionInfoFor(tab);
      renderSessionSettingsCard(tab, {
        session: tab.session,
        models: info.models || [],
        agents: info.agents || [],
        outputStyles: info.availableOutputStyles || [],
        fastSupported: fastModeSupported(info.models, tab.mainModel || _getModelId()),
        // A model whose CLI says it cannot run with thinking off: no Off, and a saved one shows as the default.
        thinkingAlwaysOn: thinkingAlwaysOn(_tabModelRow(tab)),
        // Tools, MCP servers, agents, skills, settings overrides, the debug log:
        // only on a server whose bridge reads them.
        advanced: hasCapability(tab, 'session_settings_v2'),
        onSave: (next) => _patchSession(tab, next),
      });
      return true;
    }
    case 'fast': {
      clearInput();
      const want = /^(on|true|1)$/i.test(args) ? true : /^(off|false|0)$/i.test(args) ? false : !normalizeSession(tab.session).fastMode;
      const info = _sessionInfoFor(tab);
      if (want && info.models?.length && !fastModeSupported(info.models, tab.mainModel || _getModelId())) {
        appendStatus(tab, 'The model in use does not support fast mode.');
        return true;
      }
      _patchSession(tab, { fastMode: want }, `Fast mode ${want ? 'on' : 'off'}.`);
      return true;
    }
    case 'output-style': {
      clearInput();
      const styles = _sessionInfoFor(tab).availableOutputStyles || [];
      if (!args) {
        const current = normalizeSession(tab.session).outputStyle || tab.init?.outputStyle || 'default';
        appendInfoCard(tab, { title: 'Output style', kind: 'info', html: `<div class="cp-info-row">Current: <b>${esc(current)}</b></div>${styles.length ? `<div class="cp-info-row muted">Available: ${styles.map(esc).join(', ')}. Use <code>/output-style name</code>.</div>` : '<div class="cp-info-row muted">The available styles show once this tab has started a session.</div>'}` });
        return true;
      }
      const name = args.trim();
      const match = styles.find(st => st.toLowerCase() === name.toLowerCase());
      if (styles.length && !match) { appendStatus(tab, `No output style "${name}". Available: ${styles.join(', ')}.`); return true; }
      const value = (match || name).toLowerCase() === 'default' ? '' : (match || name);
      _patchSession(tab, { outputStyle: value }, `Output style: ${value || 'default'}.`);
      return true;
    }
    case 'budget': {
      clearInput();
      const amount = Number(String(args).replace(/^\$/, ''));
      if (!args || !Number.isFinite(amount) || amount < 0) { appendStatus(tab, `Spend limit: ${normalizeSession(tab.session).maxBudgetUsd > 0 ? `$${normalizeSession(tab.session).maxBudgetUsd}` : 'none'}. Use /budget 5 to stop at $5, /budget 0 to remove it.`); return true; }
      _patchSession(tab, { maxBudgetUsd: amount }, amount > 0 ? `Spend limit: $${amount}.` : 'Spend limit removed.');
      return true;
    }
    case 'status': {
      clearInput();
      // What the session itself reported at init, not the panel's guesses.
      const rows = statusRows({ init: tab.init || null, account: tab.accountInfo || null, tab });
      if (!tab.init) {
        rows.push(['Model (selected)', _getModelId() || '(default)', '']);
        rows.push(['Effort (selected)', _effortWord(), '']);
      }
      for (const [k, v] of sessionRows(tab.session, { thinkingAlwaysOn: thinkingAlwaysOn(_tabModelRow(tab)) })) rows.push([k, v, '']);
      if (tab.sessionState) rows.push(['Session state', { running: 'running', idle: 'idle', requires_action: 'waiting for your answer' }[tab.sessionState] || tab.sessionState]);
      if (tab.fastModeState && tab.fastModeState !== 'off') rows.push(['Fast mode state', `${tab.fastModeState}${tab.fastModeReason ? ` (${fastModeReason(tab.fastModeReason)})` : ''}`, tab.fastModeState === 'on' ? 'ok' : 'warn']);
      if (tab.toolPolicy && tab.toolPolicy !== 'full') rows.push(['Tools', TOOL_POLICIES[tab.toolPolicy]?.label || tab.toolPolicy, 'warn']);
      rows.push(['Queue', String(tab.queue?.length || 0), '']);
      const html = rows.map(([k, v, tone]) => `<div class="cp-info-row"><span class="cp-doctor-k">${esc(k)}</span><span class="cp-doctor-v${tone ? ` cp-info-${classToken(tone)}` : ''}">${esc(v)}</span></div>`).join('');
      appendInfoCard(tab, { title: 'Status', kind: 'info', html });
      return true;
    }
    case 'reload-skills': {
      clearInput();
      if (!hasCapability(tab, 'reload_skills')) { appendStatus(tab, 'Reloading skills needs a newer SynaBun server: restart it to enable this.'); return true; }
      if (tab.ws?.readyState === WebSocket.OPEN) tab.ws.send(JSON.stringify({ type: 'reload_skills' }));
      return true;
    }
    case 'cost': { clearInput(); emit('cost:toggle'); return true; }
    case 'login': { clearInput(); _showAccounts(tab, '', { manage: serverAccountId(tab.accountId) }); return true; }
    case 'logout': {
      clearInput();
      if (tab.running || tab.automationActive) { appendStatus(tab, 'Finish or stop the current turn before signing out.'); return true; }
      void _claudeAuthRequest(`/api/claude/accounts/${encodeURIComponent(tab.accountId || 'default')}/auth/logout`, { method: 'POST', body: '{}' })
        .then(() => { tab.accountInfo = null; tab.terminalAuthView?.update({ loggedIn: false }); })
        .catch(() => appendStatus(tab, 'Could not sign out. Try again.'));
      return true;
    }
    case 'plan': {
      clearInput();
      // The one path for plan mode: on is the user's pick of Plan, off goes back
      // to the mode the tab was in before, and a live session is told either way.
      if (tab.planMode) _leavePlanUI(tab, { announce: false }); else setPermissionModeUI(tab, 'plan', { announce: false });
      appendStatus(tab, tab.planMode ? 'Plan mode ON — Claude will plan without making changes' : 'Plan mode OFF');
      return true;
    }
    case 'btw': {
      // /btw is a Shift+Enter interrupt; treat typed form as a no-op nudge here.
      clearInput();
      appendStatus(tab, '/btw — press Shift+Enter while Claude is processing to add context mid-turn.');
      return true;
    }
  }
  return false;
}

function send({ shift = false } = {}) {
  const tab = activeTab();
  if (!tab) return;
  if (_cliBlocked() && !tab.automationActive) {
    // The banner above the transcript says why, and offers the way out.
    _cliBanner?.nudge();
    return;
  }
  const $input = _panel?.querySelector('#cp-input');
  const $project = _panel?.querySelector('#cp-project');
  const $model = _panel?.querySelector('#cp-model');
  if (!$input) return;
  const text = $input.value.trim();
  // /permissions is local and read-only, and has a row for the run's own mode:
  // it opens while an automation run owns the tab. Nothing else does.
  if (tab.automationActive && isPermissionsCommand(text) && !tab.attachedImages.length && !tab.attachedFiles.length) {
    hideSlashHints();
    if (runSlashCommand(tab, text)) _pushPromptHistory(tab, text);
    return;
  }
  if (tab.automationActive && !tab.running) {
    appendStatus(tab, 'This conversation is owned by a running automation. Stop it before sending a manual turn.');
    return;
  }
  if (tab.automationActive && tab.running) {
    if (text || tab.attachedImages.length || tab.attachedFiles.length) {
      appendStatus(tab, 'This conversation is owned by a running automation. Stop it before sending a manual turn.');
      return;
    }
    // Stop the automation; the tab only shows it stopped once the server said so.
    fetch('/api/loop/stop', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ runId: tab.automationRunId, action: 'stop' }),
    }).then(async (res) => {
      if (res.ok) { setRunning(tab, false); return; }
      let reason = '';
      try { reason = (await res.json())?.error || ''; } catch {}
      appendStatus(tab, `Could not stop the automation${reason ? `: ${reason}` : ` (${res.status})`}. It is still running.`);
    }).catch(() => appendStatus(tab, 'Could not reach the server to stop the automation. It is still running.'));
    return;
  }
  if (!tab.ws || tab.ws.readyState !== WebSocket.OPEN) return;
  // A Compact the user started is a turn the tab does not show as running
  // (cp-compose.js): what is sent meanwhile waits in the queue, as it does
  // behind a turn. An empty send and a second /compact do nothing.
  const compactHeld = compactHolds(tab);
  if (compactHeld && isCompactCommand(text)) { $input.value = ''; autoResize(); hideSlashHints(); return; }
  if (compactHeld && !text && !tab.attachedImages.length && !tab.attachedFiles.length) return;
  if (tab.running || compactHeld) {
    if (!text && !tab.attachedImages.length && !tab.attachedFiles.length) {
      // Empty send while running = abort (stop)
      tab.ws.send(JSON.stringify({ type: 'abort' })); return;
    }
    if (shift && !compactHeld) {
      // Shift+Enter: /btw — interrupt and continue with new context
      tab.ws.send(JSON.stringify({ type: 'abort' }));
      tab._btwPending = { text, images: tab.attachedImages.length ? [...tab.attachedImages] : null, files: tab.attachedFiles.length ? [...tab.attachedFiles] : null };
      $input.value = ''; autoResize();
      appendUser(tab, text, tab._btwPending.images);
      hideSlashHints();
      return;
    }
    // Enter (default): add to queue
    const images = tab.attachedImages.length ? [...tab.attachedImages] : null;
    const files = tab.attachedFiles.length ? [...tab.attachedFiles] : null;
    $input.value = ''; autoResize();
    if (images) { tab.attachedImages = []; updateAttachBadge(); const preview = _panel?.querySelector('#cp-image-preview'); if (preview) preview.innerHTML = ''; }
    if (files) { tab.attachedFiles = []; updateAttachBadge(); }
    addToQueue(tab, text, images, files);
    hideSlashHints();
    // Pulse the count badge
    const $count = _panel?.querySelector('.cp-queue-count');
    if ($count) { $count.classList.remove('pulse'); void $count.offsetWidth; $count.classList.add('pulse'); }
    return;
  }
  if (!text && !tab.attachedImages.length && !tab.attachedFiles.length) return;

  // Clear post-plan action cards and stale exit-plan flags on new message
  tab.messagesEl?.querySelectorAll('.post-plan-card').forEach(el => { const msg = el.closest('.msg'); if (msg) msg.remove(); else el.remove(); });

  // ── Client-side slash command router (CLI parity) ──
  if (text.startsWith('/')) {
    hideSlashHints();
    if (runSlashCommand(tab, text)) {
      _pushPromptHistory(tab, text);
      return;
    }
    // Unknown slash command — fall through to send as prompt.
  }

  // A temporary chat that is over, or one the running server would save: nothing is sent.
  { const refusal = temporaryRefusal(tab, { capable: hasCapability(tab, TEMPORARY_CAPABILITY) }); if (refusal) { appendStatus(tab, refusal); return; } }

  // A message of the user's own in the tab of a run that ended: the tab is theirs from here on.
  releaseAutomationForManualUse(tab);

  // ── !bash shortcut — prefix a Bash-tool hint so Claude executes the command ──
  if (text.startsWith('!') && text.length > 1) {
    const cmd = text.slice(1).trim();
    $input.value = '';
    autoResize();
    _pushPromptHistory(tab, text);
    requestClaudeSessionTitle(tab, text, {
      cwd: ddGetValue($project) || undefined,
      model: _getModelId() || undefined,
      effort: _getEffort() || undefined,
    });
    appendUser(tab, text, null); tab.sendStartedAt = Date.now(); showThinking(tab); setRunning(tab, true);
    const bashPrompt = `Run this shell command in Bash and report the result. Do not explain, do not modify, just execute:\n\n\`\`\`bash\n${cmd}\n\`\`\``;
    const msg = {
      type: 'query', prompt: bashPrompt,
      cwd: ddGetValue($project) || undefined,
      sessionId: tab.sessionId || undefined,
      model: _getModelId() || undefined,
      effort: _getEffort() || undefined,
      windowId: _windowId,
    };
    // A shell shortcut is a query like any other: it can be the first message
    // a restored tab sends, and brings the tab's account and restrictions.
    _applySessionOptions(tab, msg);
    hideSlashHints();
    tab.ws.send(JSON.stringify(msg));
    return;
  }

  if (tab.pendingAsk && text) {
    $input.value = ''; autoResize();
    const askImages = tab.attachedImages.length ? [...tab.attachedImages] : null;
    appendUser(tab, text, askImages); tab.sendStartedAt = Date.now(); showThinking(tab); setRunning(tab, true);
    const answers = {};
    if (askImages) {
      answers[tab.pendingAsk.questionText] = text + `\n[${askImages.length} inspiration image(s) attached — visible in chat above]`;
      tab.attachedImages = [];
      updateAttachBadge();
      const preview = _panel?.querySelector('#cp-image-preview');
      if (preview) preview.innerHTML = '';
    } else {
      answers[tab.pendingAsk.questionText] = text;
    }
    sendAskAnswer(tab, tab.pendingAsk.questions, answers);
    tab.pendingAsk = null;
    return;
  }

  $input.value = ''; autoResize();
  const pendingImages = tab.attachedImages.length ? [...tab.attachedImages] : null;
  const pendingFiles = tab.attachedFiles.length ? [...tab.attachedFiles] : null;
  requestClaudeSessionTitle(tab, text, {
    cwd: ddGetValue($project) || undefined,
    model: _getModelId() || undefined,
    effort: _getEffort() || undefined,
    paths: pendingFiles?.map((file) => file.name) || [],
    hasImages: !!pendingImages?.length,
  });
  appendUser(tab, text, pendingImages, pendingFiles); tab.sendStartedAt = Date.now(); showThinking(tab); setRunning(tab, true);
  let prompt = buildPromptWithAttachments(tab, text);

  const msg = {
    type: 'query', prompt,
    cwd: ddGetValue($project) || undefined,
    sessionId: tab.sessionId || undefined,
    model: _getModelId() || undefined,
    effort: _getEffort() || undefined,
    windowId: _windowId,
  };
  _applySessionOptions(tab, msg);
  // Typed here by the user (a queued or replayed prompt is not marked).
  if (hasCapability(tab, 'origin_human')) msg.typed = true;
  if (pendingImages) {
    msg.images = pendingImages.map(i => ({ base64: i.base64, mediaType: i.mediaType }));
    tab.attachedImages = [];
    updateAttachBadge();
    const preview = _panel?.querySelector('#cp-image-preview');
    if (preview) preview.innerHTML = '';
  }
  hideSlashHints();
  _pushPromptHistory(tab, text);
  // Synthetic UserPromptSubmit hook event
  recordHookEvent(tab, 'UserPromptSubmit', text.slice(0, 50));
  tab.suggestion = '';
  _renderSuggestion(tab);
  tab.ws.send(JSON.stringify(msg));
}

// The prompt the CLI predicts next (prompt_suggestion, after a turn): a chip
// above the input. A click, or Tab on an empty input, takes it.
function _renderSuggestion(tab) {
  const area = _panel?.querySelector('.cp-input-area');
  if (!area) return;
  let chip = area.querySelector('#cp-suggestion');
  const text = tab === activeTab() ? (tab?.suggestion || '') : '';
  if (!text) { if (chip) chip.hidden = true; return; }
  if (!chip) {
    chip = document.createElement('div');
    chip.id = 'cp-suggestion';
    chip.className = 'cp-suggestion';
    chip.innerHTML = '<span class="cp-suggestion-text"></span><span class="cp-suggestion-key">Tab</span>';
    chip.addEventListener('click', () => _acceptSuggestion(activeTab()));
    area.insertBefore(chip, area.firstChild);
  }
  chip.querySelector('.cp-suggestion-text').textContent = text;
  chip.title = text;
  chip.hidden = false;
}

function _acceptSuggestion(tab) {
  const $input = _panel?.querySelector('#cp-input');
  if (!tab?.suggestion || !$input) return false;
  $input.value = tab.suggestion;
  tab.suggestion = '';
  _renderSuggestion(tab);
  autoResize();
  $input.focus();
  return true;
}

// Background work of a tab: its tasks (with a stop control each) and the
// wakeups scheduled for the session.
function _openTasks(tab) {
  const canControl = hasCapability(tab, 'task_control') && tab.ws?.readyState === WebSocket.OPEN;
  renderTasksCard(tab, {
    canControl,
    // Why a running task has no Stop here, when the server is the reason.
    controlNote: hasCapability(tab, 'task_control') ? '' : 'Stopping a task from here needs the SynaBun server restart.',
    onStop: (taskId) => tab.ws?.send(JSON.stringify({ type: 'stop_task', taskId })),
    onBackground: (toolUseId) => tab.ws?.send(JSON.stringify({ type: 'background_tasks', toolUseId })),
  });
}

// ── Message Queue System ──

const _ICON_QUEUE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><line x1="6" y1="7" x2="18" y2="7"/><line x1="6" y1="12" x2="18" y2="12"/><line x1="6" y1="17" x2="18" y2="17"/></svg>';
const _ICON_PLAY = '<svg viewBox="0 0 16 16" width="10" height="10"><polygon points="4,2 14,8 4,14" fill="currentColor"/></svg>';
const _ICON_PAUSE = '<svg viewBox="0 0 16 16" width="10" height="10"><rect x="3" y="3" width="3" height="10" fill="currentColor"/><rect x="10" y="3" width="3" height="10" fill="currentColor"/></svg>';

function addToQueue(tab, text, images, files) {
  tab.queue.push({
    id: crypto.randomUUID(),
    text,
    images: images?.length ? [...images] : null,
    files: files?.length ? [...files] : null,
    conversation: tab.conversation, // the conversation it was typed for: sent there or nowhere (cp-compose.js)
  });
  tab._queueWasActive = true;
  renderQueue(tab);
  saveTabs();
  _compactQueue.watch(tab);
  // If Claude is idle and queue was just started and not paused, auto-advance
  if (tab.queue.length === 1 && !tab.running && !tab.queuePaused && !tab._activePerm && !tab.pendingAsk) {
    setTimeout(() => advanceQueue(tab), 300);
  }
}

function renderQueue(tab) {
  // The tray's auto-close keeps a tab while its queue holds prompts (_autoCloseKeep): said at every change.
  if (tab?.pillEl) markAutoCloseKeep(tab.pillEl, _autoCloseKeep(tab));
  if (tab !== activeTab()) return;
  const $tray = _panel?.querySelector('#cp-queue-tray');
  const $items = $tray?.querySelector('.cp-queue-items');
  const $count = $tray?.querySelector('.cp-queue-count');
  if (!$tray || !$items || !$count) return;

  if (tab.queue.length === 0) {
    $tray.hidden = true;
    $tray.classList.remove('expanded');
    return;
  }

  $tray.hidden = false;
  $count.textContent = tab.queue.length;
  $tray.classList.toggle('paused', tab.queuePaused);
  if (tab.queueExpanded) $tray.classList.add('expanded');

  // Update pause button icon
  const $pause = $tray.querySelector('.cp-queue-pause');
  if ($pause) {
    $pause.classList.toggle('paused', tab.queuePaused);
    $pause.innerHTML = tab.queuePaused ? _ICON_PLAY : _ICON_PAUSE;
    $pause.title = tab.queuePaused ? 'Resume queue processing' : 'Pause queue processing';
  }

  $items.innerHTML = '';
  tab.queue.forEach((item, idx) => {
    const el = document.createElement('div');
    el.className = 'cp-queue-item';
    el.draggable = true;
    el.dataset.idx = idx;
    el.dataset.id = item.id;
    // Typed for a conversation the tab has left: the queue never sends it here (cp-compose.js).
    const stranded = !ownsQueued(tab, item);
    if (stranded) el.classList.add('stranded');

    const drag = document.createElement('span');
    drag.className = 'cp-queue-drag';
    drag.textContent = '⠿';

    const textSpan = document.createElement('span');
    textSpan.className = 'cp-queue-text';
    textSpan.textContent = (stranded ? 'Not sent (typed for another conversation): ' : '') + (item.text.length > 60 ? item.text.slice(0, 60) + '…' : item.text);
    textSpan.title = stranded ? `Typed for another conversation, so it was not sent here. Remove it, or edit it to copy its text.\n\n${item.text}` : item.text;

    const attachBadge = document.createElement('span');
    attachBadge.className = 'cp-queue-attach-badge';
    const parts = [];
    if (item.images?.length) parts.push(`${item.images.length}img`);
    if (item.files?.length) parts.push(`${item.files.length}file`);
    if (parts.length) attachBadge.textContent = parts.join('+');

    const editBtn = document.createElement('button');
    editBtn.className = 'cp-queue-edit';
    editBtn.title = 'Edit';
    editBtn.innerHTML = '<svg viewBox="0 0 16 16" width="10" height="10" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M9.5 2.5l4 4L5 15H1v-4z"/></svg>';
    editBtn.addEventListener('click', (e) => { e.stopPropagation(); editQueueItem(tab, item.id); });

    const removeBtn = document.createElement('button');
    removeBtn.className = 'cp-queue-remove';
    removeBtn.title = 'Remove';
    removeBtn.innerHTML = '<svg viewBox="0 0 16 16" width="10" height="10" fill="none" stroke="currentColor" stroke-width="2"><line x1="4" y1="4" x2="12" y2="12"/><line x1="12" y1="4" x2="4" y2="12"/></svg>';
    removeBtn.addEventListener('click', (e) => { e.stopPropagation(); removeFromQueue(tab, item.id); });

    el.appendChild(drag);
    el.appendChild(textSpan);
    if (parts.length) el.appendChild(attachBadge);
    el.appendChild(editBtn);
    el.appendChild(removeBtn);

    // Drag-to-reorder handlers
    el.addEventListener('dragstart', (e) => {
      el.classList.add('dragging');
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', String(idx));
    });
    el.addEventListener('dragend', () => {
      el.classList.remove('dragging');
      $items.querySelectorAll('.cp-queue-item').forEach(i => i.classList.remove('drag-over'));
    });
    el.addEventListener('dragover', (e) => {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      el.classList.add('drag-over');
    });
    el.addEventListener('dragleave', () => el.classList.remove('drag-over'));
    el.addEventListener('drop', (e) => {
      e.preventDefault();
      el.classList.remove('drag-over');
      const fromIdx = parseInt(e.dataTransfer.getData('text/plain'), 10);
      const toIdx = parseInt(el.dataset.idx, 10);
      if (fromIdx === toIdx || isNaN(fromIdx) || isNaN(toIdx)) return;
      const [moved] = tab.queue.splice(fromIdx, 1);
      tab.queue.splice(toIdx, 0, moved);
      renderQueue(tab);
      saveTabs();
    });

    $items.appendChild(el);
  });
}

// Prompts queued behind a Compact whose hold ends without the `done` that
// advances the queue (cp-compose.js): sent when the session can take them,
// otherwise the queue is paused where the user sees it, with the reason.
const _compactQueue = compactQueue({
  connected: (tab) => tab.ws?.readyState === WebSocket.OPEN,
  advance: (tab) => advanceQueue(tab),
  say: (tab, line) => appendStatus(tab, line),
  stop: (tab) => { tab.queuePaused = true; tab.queueExpanded = true; renderQueue(tab); saveTabs(); },
  unlabel: (tab) => { tab.compacting = false; if (tab === activeTab()) _setCompactingUI(false); },
});

function advanceQueue(tab) {
  if (tab._queueSending || !tab.queue.length || tab.queuePaused || tab.running || tab._activePerm || tab.pendingAsk || tab.pendingAskRequestId) return;
  // The socket closed under a Compact: what was queued behind it goes on when the reconnect has answered (_compactQueue).
  if (tab._queueWaits === 'session' && tab.ws?.readyState !== WebSocket.OPEN) return;
  // A Compact the user started is under way: the queue goes on when it ends (the `done` that follows it, or _compactQueue).
  _compactQueue.watch(tab);
  if (compactHolds(tab)) return;
  // The next prompt typed for this conversation; one typed for another stays in the tray (cp-compose.js).
  const next = nextQueued(tab);
  if (next < 0) return;
  if (next > 0) tab.queue.unshift(...tab.queue.splice(next, 1));
  const item = tab.queue.shift();
  tab._queueWaits = '';
  tab._queueSending = true; // until it is sent: an advance that comes meanwhile takes nothing
  // Brief highlight before sending
  const $tray = _panel?.querySelector('#cp-queue-tray');
  const firstItem = $tray?.querySelector(`.cp-queue-item[data-id="${CSS.escape(item.id)}"]`);
  if (firstItem) firstItem.classList.add('sending');
  setTimeout(() => {
    tab._queueSending = false;
    // Taken 200 ms ago: sent only if the tab still holds its conversation and has a socket; kept otherwise.
    const refused = queuedRefusal(tab, item, { connected: tab.ws?.readyState === WebSocket.OPEN });
    if (refused) _keepQueued(tab, item, refused); else _sendQueued(tab, item);
    renderQueue(tab);
    saveTabs();
    // Queue complete notification
    if (tab.queue.length === 0 && !tab.queuePaused) {
      // Will fire after this message completes via done handler
    }
  }, 200);
}

// A prompt taken off the queue that cannot be sent goes back to the front of it,
// with the reason. Without a socket the queue is paused: Resume sends it.
function _keepQueued(tab, item, refused) {
  tab.queue.unshift(item);
  if (refused === 'closed') { tab.queuePaused = true; tab.queueExpanded = true; }
  appendStatus(tab, QUEUED_REFUSAL_LINES[refused]);
}

function _sendQueued(tab, item) {
  if (!tab.ws || tab.ws.readyState !== WebSocket.OPEN) return;
  // (A temporary chat that is over, or one the running server would save: the prompt stays in the queue.)
  { const refusal = temporaryRefusal(tab, { capable: hasCapability(tab, TEMPORARY_CAPABILITY) }); if (refusal) { tab.queue.unshift(item); tab.queuePaused = true; tab.queueExpanded = true; appendStatus(tab, refusal); return; } }
  // Clear stale exit-plan flags before starting queued turn
  const $project = _panel?.querySelector('#cp-project');
  appendUser(tab, item.text, item.images, item.files);
  tab.sendStartedAt = Date.now();
  showThinking(tab);
  setRunning(tab, true);

  // Restore attachments for buildPromptWithAttachments
  if (item.files) tab.attachedFiles = item.files;
  let prompt = buildPromptWithAttachments(tab, item.text);

  // Update pill label if first message
  if (tab.label === 'New chat' && item.text) {
    tab.label = trunc(item.text, 20);
    updatePillLabel(tab);
    const headerLabel = _panel?.querySelector('.cp-session-label');
    if (headerLabel) headerLabel.textContent = tab.label;
    saveTabs();
  }

  const msg = {
    type: 'query', prompt,
    cwd: ddGetValue($project) || undefined,
    sessionId: tab.sessionId || undefined,
    model: _getModelId() || undefined,
    effort: _getEffort() || undefined,
    windowId: _windowId,
  };
  _applySessionOptions(tab, msg);
  if (item.images) {
    msg.images = item.images.map(i => ({ base64: i.base64, mediaType: i.mediaType }));
    tab.attachedImages = [];
    updateAttachBadge();
    const preview = _panel?.querySelector('#cp-image-preview');
    if (preview) preview.innerHTML = '';
  }
  tab.ws.send(JSON.stringify(msg));
}

function pauseQueue(tab) {
  tab.queuePaused = !tab.queuePaused;
  renderQueue(tab);
  saveTabs();
  if (!tab.queuePaused && !tab.running && tab.queue.length) {
    setTimeout(() => advanceQueue(tab), 300);
  }
}

function removeFromQueue(tab, id) {
  tab.queue = tab.queue.filter(i => i.id !== id);
  renderQueue(tab);
  saveTabs();
}

function editQueueItem(tab, id) {
  const $tray = _panel?.querySelector('#cp-queue-tray');
  if (!$tray) return;
  const idx = tab.queue.findIndex(i => i.id === id);
  if (idx === -1) return;
  const item = tab.queue[idx];
  const $item = $tray.querySelector(`.cp-queue-item[data-id="${id}"]`);
  const $text = $item?.querySelector('.cp-queue-text');
  if (!$text) return;

  const input = document.createElement('input');
  input.type = 'text';
  input.value = item.text;
  $text.textContent = '';
  $text.appendChild(input);
  input.focus();
  input.select();

  const commit = () => {
    const val = input.value.trim();
    if (val) {
      tab.queue[idx].text = val;
      saveTabs();
    }
    renderQueue(tab);
  };
  input.addEventListener('blur', commit, { once: true });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); input.blur(); }
    if (e.key === 'Escape') { e.preventDefault(); renderQueue(tab); }
  });
}

function clearQueue(tab) {
  tab.queue = [];
  tab.queuePaused = false;
  renderQueue(tab);
  saveTabs();
}

// ── Browser embed: live screencast inside the panel ──

function showBrowserEmbed(sessionId, url) {
  if (_browserEmbed?.sessionId === sessionId) return; // already showing this session
  hideBrowserEmbed(); // clean up any previous

  const container = _panel?.querySelector('#cp-browser-embed');
  if (!container) return;

  const canvas = container.querySelector('.cp-browser-canvas');
  const ctx = canvas.getContext('2d');
  const urlBar = container.querySelector('.cp-browser-url');
  if (url) urlBar.value = url;

  // Connect screencast WebSocket
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const ws = new WebSocket(`${proto}//${location.host}/ws/browser/${sessionId}`);
  ws.binaryType = 'blob';

  const frameRenderer = createFrameRenderer(canvas, ctx);
  _browserEmbed = { sessionId, ws, canvas, ctx, urlBar, container, frameRenderer };
  _browserEmbedVisible = true;

  ws.onmessage = (e) => {
    if (e.data instanceof Blob) {
      frameRenderer.render(e.data.slice(1));
      return;
    }
    try {
      const msg = JSON.parse(e.data);
      if (msg.type === 'navigated' || msg.type === 'loaded' || msg.type === 'init') {
        if (msg.url) urlBar.value = msg.url;
      } else if (msg.type === 'error') {
        console.warn('[claude-panel] Browser embed error:', msg.message);
      }
    } catch {}
  };

  let _cpWsReconnAttempted = false;
  ws.onclose = () => {
    if (_browserEmbed?.sessionId === sessionId) {
      if (!_cpWsReconnAttempted) {
        _cpWsReconnAttempted = true;
        console.log('[claude-panel] Browser WS closed, retrying once for', sessionId);
        setTimeout(async () => {
          // A socket refused for an earlier boot's page secret never says why: ask for this boot's first.
          await refreshPageSession(window);
          if (_browserEmbed?.sessionId !== sessionId) return;
          const proto2 = location.protocol === 'https:' ? 'wss:' : 'ws:';
          const ws2 = new WebSocket(`${proto2}//${location.host}/ws/browser/${sessionId}`);
          ws2.binaryType = 'blob';
          ws2.onmessage = ws.onmessage;
          ws2.onclose = () => { if (_browserEmbed?.sessionId === sessionId) hideBrowserEmbed(); };
          ws2.onerror = () => {};
          _browserEmbed.ws = ws2;
        }, 1500);
        return;
      }
      hideBrowserEmbed();
    }
  };

  // Show with animation
  container.classList.add('active', 'cp-browser-enter');
  container.addEventListener('animationend', () => {
    container.classList.remove('cp-browser-enter');
  }, { once: true });

  // Wire nav buttons
  _wireBrowserEmbedEvents();

  // No ResizeObserver needed — .cp-browser-canvas-wrap uses aspect-ratio: 16/10
  // and .cp-browser-canvas uses width: 100%; height: 100% via CSS.
  // Frames scale via canvas buffer dimensions + CSS layout automatically.
}

function hideBrowserEmbed() {
  if (!_browserEmbed) return;
  const { ws, container, ro, frameRenderer } = _browserEmbed;
  if (frameRenderer) frameRenderer.destroy();
  if (ro) ro.disconnect();
  if (ws && ws.readyState <= WebSocket.OPEN) ws.close();
  if (container) {
    container.classList.remove('active', 'cp-browser-enter');
  }
  _browserEmbed = null;
  _browserEmbedVisible = false;
}

function _browserSend(msg) {
  if (_browserEmbed?.ws?.readyState === WebSocket.OPEN) {
    _browserEmbed.ws.send(JSON.stringify(msg));
  }
}

function _wireBrowserEmbedEvents() {
  const container = _panel?.querySelector('#cp-browser-embed');
  if (!container || container._cpWired) return;
  container._cpWired = true;

  const canvas = container.querySelector('.cp-browser-canvas');
  const urlBar = container.querySelector('.cp-browser-url');

  // Nav buttons
  container.querySelector('.cp-browser-back')?.addEventListener('click', () => _browserSend({ type: 'back' }));
  container.querySelector('.cp-browser-fwd')?.addEventListener('click', () => _browserSend({ type: 'forward' }));
  container.querySelector('.cp-browser-reload')?.addEventListener('click', () => _browserSend({ type: 'reload' }));

  // URL bar enter to navigate
  urlBar?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      let navUrl = urlBar.value.trim();
      if (navUrl && !navUrl.match(/^https?:\/\//)) navUrl = 'https://' + navUrl;
      _browserSend({ type: 'navigate', url: navUrl });
    }
  });

  // Close embed button
  container.querySelector('.cp-browser-close-embed')?.addEventListener('click', () => hideBrowserEmbed());

  // Detach button — pop into floating window
  container.querySelector('.cp-browser-detach')?.addEventListener('click', () => detachBrowserEmbed());

  // ── Forward mouse/keyboard from canvas to browser ──
  function canvasCoords(e) {
    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / rect.width;
    const scaleY = canvas.height / rect.height;
    return { x: (e.clientX - rect.left) * scaleX, y: (e.clientY - rect.top) * scaleY };
  }

  canvas.addEventListener('click', (e) => {
    const { x, y } = canvasCoords(e);
    _browserSend({ type: 'click', x, y });
  });
  canvas.addEventListener('dblclick', (e) => {
    const { x, y } = canvasCoords(e);
    _browserSend({ type: 'dblclick', x, y });
  });
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    _browserSend({ type: 'wheel', deltaX: e.deltaX, deltaY: e.deltaY });
  }, { passive: false });

  canvas.tabIndex = 0;
  canvas.addEventListener('keydown', (e) => {
    e.preventDefault();
    if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      _browserSend({ type: 'keypress', text: e.key });
    } else {
      _browserSend({ type: 'keydown', key: e.key });
    }
  });
  canvas.addEventListener('keyup', (e) => {
    e.preventDefault();
    if (e.key.length > 1) _browserSend({ type: 'keyup', key: e.key });
  });
}

function detachBrowserEmbed() {
  if (!_browserEmbed) return;
  const { sessionId, urlBar } = _browserEmbed;
  const url = urlBar?.value || '';
  // Close the embedded view (WS disconnect) — server supports multiple WS clients,
  // so the floating window will connect its own WS to the same session
  hideBrowserEmbed();
  // Reconnect as a floating window via the terminal system
  emit('browser:reconnect', { sessionId, url });
}

// ── Browser embed sync listeners (wired once on init) ──
let _browserSyncWired = false;
function _wireBrowserSync() {
  if (_browserSyncWired) return;
  _browserSyncWired = true;

  // Browser sessions are always rendered as floating windows — no side panel embed.
  // sync:browser:created, claude-panel:show-browser, and claude-panel:ensure-open
  // are intentionally NOT handled here.
}

function autoResize() {
  const $input = _panel?.querySelector('#cp-input');
  if (!$input) return;
  $input.style.height = 'auto';
  const maxH = 180;
  const h = Math.min($input.scrollHeight, maxH);
  $input.style.height = h + 'px';
  // Add fade mask when content overflows
  if ($input.scrollHeight > $input.clientHeight + 2) {
    $input.classList.add('scrollable');
  } else {
    $input.classList.remove('scrollable');
  }
}

// ── Config loading ──
async function loadConfig() {
  try {
    const res = await fetch('/api/claude/config').then(r => r.json());
    if (!res.ok) return;
    _projects = res.projects || [];
    _models = res.models || [];
    _modelsFetchedAt = Date.now();
    _modelsSource = res.modelsSource || '';

    // Detect server restart — scrub runtime-only state but preserve resumable
    // session identity so sidepanel pills still open the underlying Claude
    // session after the server reboots.
    if (res.bootId) {
      const savedBoot = storage.getItem(STOR.bootId);
      if (savedBoot && savedBoot !== res.bootId) {
        _scrubStaleTabState(STOR.tabs);
        _scrubStaleTabState(STOR.tabsLegacy);
      }
      storage.setItem(STOR.bootId, res.bootId);
    }

    const $project = _panel?.querySelector('#cp-project');
    const $model = _panel?.querySelector('#cp-model');

    if ($project) {
      const saved = activeTab()?.project ?? storage.getItem(STOR.project);
      const items = sessionProjectItems(_projects, saved);
      ddPopulate($project, items, saved || '');
      if (saved) loadBranches(saved);
    }

    if ($model) {
      // Ids come from the CLI and are already spawn-ready (they carry any `[1m]` suffix),
      // so they are used verbatim as the selector value.
      const items = _models.map(m => ({ value: m.id, label: m.label }));
      // Apply user's default model preference (per-tab model restored later by switchTab())
      const defModel = _resolveModelValue(items, _getDefaultModel());
      ddPopulateModels($model, items, defModel);
      // Clean up stale global key (model now lives per-tab only)
      storage.removeItem(STOR.model);
      // Models arrive async — re-gate Think now that effortLevels are known.
      _syncThinkAvailability();
    }
  } catch {}
}

// loadConfig() runs once, when the panel is built, but the CLI updates itself while
// this page stays open — so without this the picker keeps offering whatever the CLI
// knew at page load (Opus 5, after 2.1.280 had shipped Opus 5.5). Re-ask whenever
// someone is about to look at the list: panel shown, model menu opened. The server
// answers from a cache keyed to the CLI binary, so this is a local round trip unless
// the CLI actually changed. A fallback list skips the 30s throttle, so the first look
// after a failed discovery (e.g. mid-restart) repairs it.
const MODELS_REFRESH_MS = 30_000;

function refreshModels() {
  if (_modelsRefresh) return _modelsRefresh;
  if (_modelsSource !== 'fallback' && Date.now() - _modelsFetchedAt < MODELS_REFRESH_MS) {
    return Promise.resolve();
  }
  _modelsRefresh = (async () => {
    try {
      const res = await fetch('/api/claude/models').then(r => r.json());
      const models = Array.isArray(res?.models) ? res.models : [];
      if (!res?.ok || !models.length) return;
      _modelsFetchedAt = Date.now();
      // Never trade a verified list for the unverified fallback: a discovery that
      // failed mid-update must not strip the versions off a working picker.
      if (res.source === 'fallback' && _modelsSource !== 'fallback' && _models.length) return;
      _modelsSource = res.source || '';
      if (JSON.stringify(models) === JSON.stringify(_models)) return;
      // What a running session reported about its models stays on top of the catalog.
      _models = mergeSessionModels(models, _sessionInfoSeen?.models).models;
      const $model = _panel?.querySelector('#cp-model');
      if (!$model) return;
      // Same resolution switchTab() applies: keep the tab's model when the CLI still
      // offers it, otherwise land on the CLI default rather than a blank dropdown.
      const items = _models.map(m => ({ value: m.id, label: m.label }));
      const tab = activeTab();
      const modelVal = _resolveModelValue(items, tab?.model || _getDefaultModel());
      ddPopulateModels($model, items, modelVal);
      if (tab && modelVal && modelVal !== tab.model) { tab.model = modelVal; saveTabs(); }
      _syncThinkAvailability();
      // The gauge falls back to the catalog's window until the CLI reports one.
      if (tab) renderGauge(tab);
    } catch {
      // Server restarting or unreachable — the next trigger retries.
    } finally {
      _modelsRefresh = null;
    }
  })();
  return _modelsRefresh;
}

// 60s per-path cache — switchTab calls this on EVERY tab switch; without the
// cache each switch pays a network round-trip before the branch dropdown
// settles, which reads as tab-switch lag.
const _branchCache = new Map(); // path → { at, branches, current }
const BRANCH_CACHE_MS = 60_000;

let _branchRequest = 0;
async function loadBranches(path) {
  const request = ++_branchRequest;
  const $branch = _panel?.querySelector('#cp-branch');
  if (!$branch) return;
  ddPopulate($branch, [], '');
  if (!path) return;
  const current = () => request === _branchRequest && (!activeTab() || activeTab().project === path);
  const cached = _branchCache.get(path);
  if (cached && Date.now() - cached.at < BRANCH_CACHE_MS) {
    if (current()) ddPopulate($branch, cached.branches.map(b => ({ value: b, label: b })), cached.current || '');
    return;
  }
  try {
    const res = await fetch(`/api/terminal/branches?path=${encodeURIComponent(path)}`).then(r => r.json());
    if (!current()) return;
    const branches = Array.isArray(res.branches) ? res.branches : [];
    _branchCache.set(path, { at: Date.now(), branches, current: res.current });
    ddPopulate($branch, branches.map(b => ({ value: b, label: b })), res.current || '');
  } catch { /* keep the cleared selector; never show another checkout's branch */ }
}

// ── Recall Profile ──

const RECALL_PROFILES_META = [
  { value: 'quick',    label: 'Quick',    hint: '3 results' },
  { value: 'balanced', label: 'Balanced', hint: '5 results' },
  { value: 'deep',     label: 'Deep',     hint: '10 results' },
  { value: 'custom',   label: 'Custom',   hint: 'custom' },
];
const RECALL_PROFILE_DEFAULTS = {
  quick:    { limit: 3,  minImportance: 5, minScore: 0.45, maxChars: 300,  includeSessions: 'never',  recencyBoost: false },
  balanced: { limit: 5,  minImportance: 0, minScore: 0.30, maxChars: 0,    includeSessions: 'auto',   recencyBoost: false },
  deep:    { limit: 10, minImportance: 0, minScore: 0.20, maxChars: 0,    includeSessions: 'always', recencyBoost: false },
};

let _recallProfile = 'balanced';

async function loadRecallProfile() {
  const $recall = _panel?.querySelector('#cp-recall');
  if (!$recall) return;
  try {
    const data = await fetch('/api/display-settings').then(r => r.json());
    if (data.profile) _recallProfile = data.profile;
  } catch {}
  populateRecallDropdown($recall);
}

function populateRecallDropdown($dd) {
  const menu = $dd.querySelector('.cp-dd-menu');
  const label = $dd.querySelector('.cp-dd-label');
  if (!menu || !label) return;
  menu.innerHTML = '';
  const matched = RECALL_PROFILES_META.find(p => p.value === _recallProfile);
  label.textContent = matched ? matched.label : _recallProfile;
  $dd.classList.add('has-value');
  $dd._value = _recallProfile;
  for (const p of RECALL_PROFILES_META) {
    const el = document.createElement('div');
    el.className = 'cp-dd-item' + (p.value === _recallProfile ? ' selected' : '');
    el.dataset.value = p.value;
    el.innerHTML = `<span>${esc(p.label)}</span><span style="opacity:0.35;margin-left:auto;font-size:9px">${esc(p.hint)}</span>`;
    el.style.display = 'flex'; el.style.gap = '6px';
    el.addEventListener('click', () => {
      if (p.value === _recallProfile) { $dd.classList.remove('open'); return; }
      _recallProfile = p.value;
      $dd._value = p.value;
      label.textContent = p.label;
      $dd.classList.remove('open');
      menu.querySelectorAll('.cp-dd-item').forEach(o => o.classList.remove('selected'));
      el.classList.add('selected');
      saveRecallProfile(p.value);
    });
    menu.appendChild(el);
  }
}

async function saveRecallProfile(profile) {
  try {
    const current = await fetch('/api/display-settings').then(r => r.json());
    const defaults = RECALL_PROFILE_DEFAULTS[profile] || current.recallDefaults || RECALL_PROFILE_DEFAULTS.balanced;
    await fetch('/api/display-settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...current, profile, recallDefaults: profile !== 'custom' ? defaults : current.recallDefaults }),
    });
  } catch (e) {
    console.error('Failed to save recall profile:', e);
  }
}

// Pass a numeric `knownWidth` during drag-resize to skip the getBoundingClientRect
// measure (we already know the target width) and avoid a forced reflow every frame.
function syncReservedWidth(knownWidth) {
  syncSidepanelLayout(PANEL_OWNER, knownWidth);
}

// ── CLI installation status (banner + send-block) ──
// One controller (ui-cli-banner.js) draws the banner above the transcript while
// Claude Code is not usable: not installed (with Install, which runs Anthropic's
// own installer on the server), being installed, failed to install, or found but
// failed to start (with the error it gave). It also holds the class that keeps
// sending off. What it says is cli-install-view.js (`cliInstall.*` strings).
function _cliBannerController() {
  if (!_cliBanner) {
    _cliBanner = mountCliBanner({
      toolKey: 'claude-code',
      prefix: 'cp',
      panel: () => _panel,
      anchor: () => _panel?.querySelector('#cp-messages-container'),
      onBlockedChange: (blocked) => {
        const $send = _panel?.querySelector('#cp-send');
        if (!$send) return;
        if (blocked) { $send.disabled = true; return; }
        const tab = activeTab();
        const $input = _panel?.querySelector('#cp-input');
        if (tab?.running) $send.disabled = false;
        else $send.disabled = !$input?.value.trim() && !tab?.attachedImages?.length && !tab?.attachedFiles?.length;
      },
    });
  }
  return _cliBanner;
}

/** Sending is held back: Claude Code is missing, broken, failed to install, or being installed. */
function _cliBlocked() {
  return !!_cliBanner?.blocked();
}

function _refreshCliBanners() {
  if (!_panel) return;
  _cliBannerController().refresh();
}

// A session could not start Claude Code: "failed to start" with its words at
// once, then the server is asked again and its answer decides what stays.
export function flagClaudeCliInstallFailure(reason = null) {
  _cliBannerController().flagFailure(reason);
}

function _ensureCliSubscription() {
  _cliBannerController();
}

// ── Delegated transcript actions ──
// One listener on the permanent container replaces per-element listeners on
// every copy button / file link / generic tool header across every tab
// (hundreds of cards × N tabs). Bonus: controls on snapshot-restored DOM
// (whose listeners were lost to innerHTML serialization) work again.
// Specialized cards (cp-bash/cp-diff/cp-agent + interactive perm/ask/plan
// widgets) keep their own listeners — the delegate skips them.
function _onMessagesClick(e) {
  // A code block's Copy button is taken by ui-code-copy.js before this listener sees the click.
  // A run of repeated MCP calls: its badge shows or folds the calls after the first.
  const mcpBadge = e.target.closest('.tool-mcp-badge');
  if (mcpBadge) {
    const first = mcpBadge.closest('.tool-card');
    if (first) {
      first.dataset.mcpOpen = first.dataset.mcpOpen === '1' ? '0' : '1';
      try { collapseAdjacentMcpTools(first.parentElement); } catch {}
    }
    return;
  }
  // File links (a.file-link, and the links of a message's Markdown) are taken by _fileLinkOptions below.
  const hdr = e.target.closest('.tool-hdr');
  if (hdr && !e.target.closest('button, a, input, select, textarea')) {
    const card = hdr.closest('.tool-card');
    // Bash, diff and agent cards toggle through their own header listener,
    // except when they came back from a snapshot (it holds no listeners).
    if (card && (card.dataset.restored === '1' || (!card.classList.contains('cp-bash-card') && !card.classList.contains('cp-diff-card')
        && !card.classList.contains('cp-agent-card')))) {
      card.classList.toggle('open');
    }
  }
}

// ── File links ──
// A link to a file the code editor can open opens it there (ui-file-links.js, shared with the other panels).
// The same delegation as above: it covers streaming, finished and snapshot-restored messages of every tab.
const _fileLinkOptions = {
  // A relative path is a path in the folder of the tab the message belongs to.
  cwd: (link) => {
    const tab = _tabs.find((t) => t.messagesEl?.contains(link)) || activeTab();
    return tab?.init?.cwd || tab?.project || '';
  },
  textLinks: 'a.file-link',
  // A path the editor does not open keeps what a click on it did: it is copied.
  copyPath: (link) => {
    const path = (link.textContent || '').replace(/:\d+$/, '');
    link.style.opacity = '0.5';
    setTimeout(() => { link.style.opacity = ''; }, 300);
    return navigator.clipboard.writeText(path);
  },
};

// ── Public API ──
let _readyPromise = null;
async function _ensureClaudePanelReady() {
  if (_readyPromise) return _readyPromise;
  if (!_panel) {
    _readyPromise = (async () => {
      injectStyles();
      _panel = buildPanel();
      document.body.appendChild(_panel);
      registerSidepanel({
        owner: PANEL_OWNER, provider: 'claude', element: _panel,
        header: _panel.querySelector('.cp-header'), actions: _panel.querySelector('.cp-header-actions'),
        buttonClass: 'cp-header-btn', dockHandle: _panel.querySelector('.cp-resize-handle'),
        applyVisibility: applyClaudeVisibility,
      });
      wireEvents();
      _panel.querySelector('#cp-messages-container')?.addEventListener('click', _onMessagesClick);
      wireFileLinks(_panel.querySelector('#cp-messages-container'), _fileLinkOptions);
      await loadConfig();   // must complete before restoreTabs — checks server boot ID
      loadSkills();
      restoreTabs();
      setTimeout(() => {
        loadMonthlyCost();
        syncSessionCosts();
      }, 400);
      _wireBrowserSync();
      _startHeartbeat();
      window.dispatchEvent(new CustomEvent('sidepanel-tray:provider-loaded', { detail: { provider: 'claude' } }));
      _ensureCliSubscription();
    })();
    return _readyPromise;
  }
}

export async function toggleClaudePanel() {
  // Decided by what was on screen when it was asked: another panel taking the slot during the wait (the
  // Assistant, shown by a worker card's Back) must not turn a hide into a show.
  const show = !_visible;
  await _ensureClaudePanelReady();
  setSidepanelVisible(PANEL_OWNER, show);
}

function applyClaudeVisibility(visible) {
  _visible = visible;
  if (_visible) {
    // On screen first. The shared controller has already reserved this panel's width (the dock moved left
    // for it): if making a tab threw before the class was set, the reservation stayed with no panel in it.
    _panel.classList.add('open');
    if (_tabs.length === 0) createTab(null, 'New chat');
    state.lastActivePanel = 'claude';
    syncReservedWidth();
    _panel.querySelector('#cp-input')?.focus();
    _refreshCliBanners();
    refreshModels();
  } else {
    const tab = activeTab();
    const $input = _panel?.querySelector('#cp-input');
    if (tab && $input) tab.draft = $input.value;
    closeContextMenu();
    _panel.classList.remove('open');
    syncReservedWidth();
  }
  renderPills(); // Sync pill visibility with panel open/close state
  emit('claude-panel:visibility', _visible);
  if (_visible) emit('claude-panel:show');
  window.dispatchEvent(new Event('resize'));
}

export function isClaudePanelOpen() { return _visible; }

/**
 * Boot the panel without showing it (ui-sidepanel-tray.js, when a tab saved while it worked comes back
 * after a reload): its tabs reconnect and reattach, so their pills say what the sessions do now.
 */
export async function bootClaudePanel() {
  await _ensureClaudePanelReady();
}

export function endHostedClaudeSessions() {
  while (_tabs.length) closeTab(_tabs.length - 1);
}

export async function attachClaudeAutomation(run, { focus = !!run?.focus, isCancelled = () => false } = {}) {
  if (!run?.runId || !run?.providerSessionId) return { ok: false, reason: 'identity_pending' };
  await _ensureClaudePanelReady();
  if (isCancelled()) return { ok: false, reason: 'dismissed' };
  // The user continued this run's tab by hand after the run ended: it stays theirs. The dock's
  // Focus raises it; the run is let go again, and nothing in the tab changes.
  const own = _tabs.find((entry) => !entry.automationRunId && entry.releasedRunId === run.runId && entry.sessionId === run.providerSessionId);
  if (own && !(run.status === 'starting' || run.status === 'running')) {
    window.dispatchEvent(new CustomEvent('native-loop:dismissed', { detail: { runId: run.runId } }));
    if (focus) {
      if (!_visible) await toggleClaudePanel();
      const ownIdx = _tabs.indexOf(own);
      if (ownIdx >= 0) switchTab(ownIdx);
    }
    return { ok: true, tabId: own.id, released: true };
  }
  let tab = _tabs.find((entry) => entry.automationRunId === run.runId)
    || _tabs.find((entry) => entry.sessionId === run.providerSessionId);
  if (!tab) {
    tab = _tabs.find((entry) => !entry.sessionId && !entry.running && !entry.turns && !keepsNothing(entry)
      && (!entry.draft || !entry.draft.trim()) && (!entry.queue || entry.queue.length === 0)) || null;
    if (tab) {
      tab.id = run.runId;
      tab.sessionId = run.providerSessionId;
      if (tab.messagesEl) tab.messagesEl.dataset.tabId = run.runId;
      if (tab.pillEl) tab.pillEl.dataset.tabId = run.runId;
    } else {
      tab = createTab(null, run.title || 'Automation', {
        autoSwitch: false,
        id: run.runId,
      });
    }
  }
  if (!tab) return { ok: false, reason: 'tab_limit' };
  const running = run.status === 'starting' || run.status === 'running';
  // A dispatched worker a server restart cut off: suspended until the next start resumes it as the same run
  // (lib/assistant-dispatch.js). It still owns this tab; nothing of its cut-off turn runs any more.
  const suspended = run.status === 'suspended';
  tab.automationRunId = run.runId;
  tab.automationActive = running || suspended;
  tab.automationOwnerId = nativeLoopWindowId;
  tab.releasedRunId = null;
  tab.sdkMode = true;
  tab.sessionId = run.providerSessionId;
  tab.label = run.title || tab.label || 'Automation';
  tab.project = run.cwd || tab.project;
  tab.model = run.model || tab.model;
  tab.effort = run.effort || tab.effort;
  // A warm worker whose turn ended on a question needs you, like one with a card up (setRunning repaints).
  tab.automationAwaits = runAwaitsAnswer(run);
  // Whether a turn is in progress is the run's word (runTurnLive): a warm worker between turns is alive, not
  // working, and a run that ended works no more. A tab still showing a turn the run says is over ends it here
  // (finishTab: the spinner, the thinking row, the stream, the statusline), whether or not that turn's result
  // event ever reached this window; the run's own events keep it at work only while the run says so.
  const working = runTurnLive(run);
  if (working) setRunning(tab, true);
  else if (tab.running) finishTab(tab, true);
  else setRunning(tab, false);
  updatePillLabel(tab);
  tab._automationIteration = run.currentIteration;
  // Resumed after a server restart: what the run did while this window was away (the continuation prompt, its first
  // steps: events sent before the page reconnected) is in its transcript, not in this tab, which reads it again.
  // That holds for a run that resumed and ended while this window was away too.
  const resumes = Number(run.resumes) || 0;
  const resumedSinceSeen = resumes > (tab._automationResumes || 0);
  if (tab._automationHydrated && resumedSinceSeen) tab._automationHydrated = false;
  if (!tab._automationHydrated) {
    tab._automationHydrated = true;
    if (tab.messagesEl) tab.messagesEl.innerHTML = '';
    await loadSessionHistory(run.providerSessionId, tab.messagesEl).catch(() => {});
    if (isCancelled() || tab.closed) {
      await detachClaudeAutomation(run.runId);
      return { ok: false, reason: 'dismissed' };
    }
  }
  if (running && resumedSinceSeen && tab._automationResumes !== undefined) appendStatus(tab, 'Resumed after the server restart — the run continues here.');
  tab._automationResumes = Math.max(tab._automationResumes || 0, resumes);
  if (suspended) _showRunSuspended(tab, run);
  else tab._automationSuspendedAt = null;
  // An ended run's CLI is gone, and every background shell or Monitor with it.
  if (!running && !suspended) _endRunBackgroundWork(tab);
  // (A dispatched worker's failure, with its reason, is on its end card.)
  if (run.status === 'failed' && run.error && !isDispatchedRun(run) && tab._automationLifecycleError !== run.error) {
    tab._automationLifecycleError = run.error;
    appendError(tab, run.error);
  }
  syncWorkerQuestionQueue(tab, run, {
    open: (id, pending) => handleControlRequest(tab, { request_id: id, request: { tool_name: 'AskUserQuestion', input: pending.input || { questions: pending.questions } } }),
    close: (id) => {
      const card = tab.messagesEl?.querySelector(`[data-worker-question-id="${CSS.escape(id)}"]`);
      card?.querySelectorAll('button, input, textarea').forEach((el) => { el.disabled = true; });
      const submit = card?.querySelector('.ask-submit');
      if (submit) submit.textContent = t('workerQuestion.resolved');
      tab.pendingAskRequestId = null; tab.pendingAskToolUseId = null;
      tab.pendingAskBufferedAnswer = null; tab.askRenderedViaControl = false;
      // The same provider turn resumes; release messages buffered while its question was open.
      _flushMsgBuffer(tab);
    },
  });
  trackWorkerEnd(run, { apply: (view) => showWorkerEnd(tab, view), busy: hasLiveBackgroundWork(tab) });
  // (The card is drawn only when what it says changes: a transcript read again meanwhile gets it back.)
  placeWorkerEnd(tab);
  // The mode control is hidden while the run is active and back when it ended.
  if (tab === activeTab()) populateModeDropdown(_panel?.querySelector('#cp-mode'), tab);
  if (tab === activeTab()) {
    const project = _panel?.querySelector('#cp-project');
    if (project) ddPopulate(project, sessionProjectItems(_projects, tab.project), tab.project);
    loadBranches(tab.project);
  }
  const idx = _tabs.indexOf(tab);
  if (focus) {
    if (!_visible) await toggleClaudePanel();
    if (idx >= 0) switchTab(idx);
  } else {
    renderPills();
    saveTabs();
  }
  return { ok: true, tabId: tab.id };
}

export function handleClaudeAutomationEvent(runId, payload) {
  const tab = _tabs.find((entry) => entry.automationRunId === runId);
  const event = payload?.event || payload;
  if (!tab || tab.closed || !event) return false;
  if (event.type === 'synabun.user_prompt') {
    const key = `${payload?.iteration || event.iteration || tab._automationIteration || 0}:${event.text || ''}`;
    tab._automationPromptKeys ||= new Set();
    if (!tab._automationPromptKeys.has(key)) {
      tab._automationPromptKeys.add(key);
      appendUser(tab, event.text || '');
    }
    return true;
  }
  if (event.type === 'synabun.error') {
    // Every run's end disposes its SDK query, and the SDK says so in these words: not a failure.
    if (isEndOfRunAbort(event.message)) return true;
    appendError(tab, event.message || 'Claude Code automation failed');
    return true;
  }
  // The run's turn waits for its own background work (lib/claude-background-hold.js): say so once per change.
  if (event.type === 'synabun.background_wait') {
    const line = backgroundWaitLine(event);
    if (line && line !== tab._backgroundWaitLine) appendStatus(tab, line);
    tab._backgroundWaitLine = line || null;
    return true;
  }
  handleTabMsg(tab, { type: 'event', event, fromRun: true });
  // Background agents still running keep a warm worker's "Task complete" away.
  if (event.type === 'system' || event.type === 'result') updateWorkerEndBusy(runId, hasLiveBackgroundWork(tab));
  return true;
}

function hasLiveBackgroundWork(tab) {
  for (const task of tab?.tasks?.values?.() || []) {
    if (task && !task.ambient && isTaskRunning(task)) return true;
  }
  return false;
}

const LOST_TURN_LINE = 'Connection lost — this turn did not survive the disconnect.';
// What a tab says when the turn it showed did not survive a lost connection. When its session is a dispatched worker's
// (a tab opened on that session), the line says what became of the run: resumed after a server restart (in its own
// tab), or how it ended, with its reason. A tab the user continued by hand after its run ended keeps the generic line:
// the turn that was cut off was the user's own.
async function _lostTurnLine(tab) {
  if (!tab?.sessionId || tab.releasedRunId) return LOST_TURN_LINE;
  try {
    const res = await fetch('/api/sidepanel-runs');
    const runs = res.ok ? ((await res.json())?.runs || []) : [];
    const run = runs.find((item) => item?.providerSessionId === tab.sessionId && isDispatchedRun(item));
    if (!run) return LOST_TURN_LINE;
    if (run.status === 'suspended') return 'SynaBun restarted — this worker run is being resumed in its own tab.';
    if (run.status === 'starting' || run.status === 'running') {
      return Number(run.resumes) > 0 ? 'SynaBun restarted — this worker run was resumed and continues in its own tab.' : LOST_TURN_LINE;
    }
    let dispatch = null;
    try {
      const reply = await fetch(`/api/assistant/runs/${encodeURIComponent(run.runId)}`);
      if (reply.ok) dispatch = (await reply.json())?.run || null;
    } catch {}
    const view = workerEndView(run, dispatch);
    return view ? `This session's worker run ended: ${view.title}${view.detail ? ` — ${view.detail}` : ''}` : LOST_TURN_LINE;
  } catch {
    return LOST_TURN_LINE;
  }
}

// A run tab whose run the server suspended as it restarted (status 'suspended'): its turn was cut off, so the tab
// stops looking busy (spinner, a tool row and its timer, background shells: all went with the CLI) and says the run
// resumes. Once per suspension.
function _showRunSuspended(tab, run) {
  const key = run?.suspendedAt || 'suspended';
  if (tab._automationSuspendedAt === key) return;
  tab._automationSuspendedAt = key;
  finishTab(tab, true);
  _closeCutOffTools(tab);
  appendStatus(tab, 'SynaBun restarted — resuming this run…');
}

// Every tool call of the tab still waiting for its result is closed as cut off, through the path a result takes (the
// card's state, its timer, an agent card), and the background work the tab showed is over.
function _closeCutOffTools(tab) {
  const $msgs = tab?.messagesEl;
  if (!$msgs) return;
  for (const card of $msgs.querySelectorAll('.tool-card[data-tool-id]')) {
    if (card.classList.contains('tool-ok') || card.classList.contains('tool-error') || card.dataset.resolved === '1') continue;
    if (!card.dataset.toolId) continue;
    try { updateToolResult(tab, { type: 'tool_result', tool_use_id: card.dataset.toolId, is_error: true, content: 'Cut off by the server restart.' }); } catch {}
  }
  let shells = false;
  for (const task of tab.bgTasks?.values?.() || []) {
    if (task?.status === 'running') { task.status = 'stopped'; shells = true; }
  }
  if (shells) { try { renderBgTray(tab); } catch {} }
  try { tab.bg?.ended(); } catch {}
  _setBackgroundWork(tab, []);
}

// A run that ended (completed, stopped, failed): its CLI process is gone, so nothing it ran in the background runs
// any more. The tasks it never reported the end of (the run closed its query first) are ended here, or the
// Background work card shows them running forever.
function _endRunBackgroundWork(tab) {
  let changed = false;
  try { changed = endRunningTasks(tab.tasks) > 0; } catch {}
  try { tab.bg?.ended(); } catch {}
  let shells = false;
  for (const task of tab.bgTasks?.values?.() || []) {
    if (task?.status === 'running') { task.status = 'stopped'; shells = true; }
  }
  if (shells) { try { renderBgTray(tab); } catch {} }
  if ((tab.backgroundWork || []).length) _setBackgroundWork(tab, []);
  else if (changed || shells) updatePillRunning(tab);
  // An open tasks card follows along.
  if ((changed || shells) && tab.messagesEl?.querySelector('.cp-tasks-card')) { try { _openTasks(tab); } catch {} }
}

// The end of a worker the Assistant dispatched (ui-worker-end.js): one card,
// the last row of its transcript. Its button closes this tab the way the X
// does (a warm worker that finished its task is completed, one still at work
// is stopped; its record stays for the Assistant) and shows the Assistant
// session that dispatched it.
function showWorkerEnd(tab, view) {
  tab._workerEnd = view || null;
  const $msgs = tab.messagesEl;
  if (!$msgs || tab.closed) return;
  $msgs.querySelectorAll(`.${WORKER_END_CLASS}`).forEach((el) => el.remove());
  if (!view) return;
  $msgs.appendChild(buildWorkerEndCard(view, {
    classes: { card: 'cp-worker-end', title: 'post-plan-header', actions: 'post-plan-actions', button: 'post-plan-action pp-primary' },
    onBack: () => leaveWorkerTab(view, () => {
      const idx = _tabs.indexOf(tab);
      if (idx >= 0) closeTab(idx);
    }),
  }));
  if (tab === activeTab()) scrollEnd(true);
}

// The card is drawn once per change of what it says (ui-worker-end.js), and a transcript read again
// meanwhile (a reconnect, a resume after a server restart) drops it with the rest: put it back, as the last
// row, from what the tab keeps of it. Nothing happens for a tab without a card or with its card in place.
function placeWorkerEnd(tab) {
  const view = tab?._workerEnd;
  const $msgs = tab?.messagesEl;
  if (!view || !$msgs || tab.closed) return;
  if ($msgs.querySelector(`.${WORKER_END_CLASS}`)) return;
  showWorkerEnd(tab, view);
}

// The user sends a message of their own in the tab of a run that ended (Codex's
// releaseAutomationForManualUse): the run's end card goes, the tab stops following
// the run, and the router leaves the run alone, so nothing of it comes back here.
// A run that is still going keeps its tab (the composer refuses a manual turn then).
function releaseAutomationForManualUse(tab) {
  if (!tab?.automationRunId || tab.automationActive) return false;
  const runId = tab.automationRunId;
  forgetWorkerEnd(runId);
  showWorkerEnd(tab, null);
  tab.automationRunId = null;
  tab.automationOwnerId = null;
  tab.releasedRunId = runId;
  window.dispatchEvent(new CustomEvent('native-loop:dismissed', { detail: { runId } }));
  saveTabs();
  return true;
}

export async function detachClaudeAutomation(runId) {
  const idx = _tabs.findIndex((entry) => entry.automationRunId === runId);
  if (idx < 0) return false;
  closeTab(idx, { detachAutomation: true });
  return true;
}

/** Open the panel (if closed) and pre-fill the input with text, placing cursor at the end.
 *  If opts.asFile is true or text looks like a file path, attach as a file chip instead. */
export async function sendToPanel(text, opts = {}) {
  if (!_visible) await toggleClaudePanel();

  // Create a fresh tab if requested
  if (opts.newTab) {
    createTab(null, opts.tabLabel || 'New chat');
  }

  const tab = activeTab();
  if (!tab) return;

  // Detect file paths — attach as file chip instead of text (skip for autoSubmit — those are commands, not paths)
  const looksLikePath = !opts.autoSubmit && (opts.asFile || /^[A-Za-z]:[/\\]/.test(text) || (text.startsWith('/') && text.includes('/') && !text.includes(' ')));
  if (looksLikePath) {
    _attachPathToTab(tab, text);
    _panel?.querySelector('#cp-input')?.focus();
    return;
  }

  const $input = _panel?.querySelector('#cp-input');
  if (!$input) return;
  const existing = $input.value;
  if (existing && !existing.endsWith('\n') && !existing.endsWith(' ')) {
    $input.value = existing + ' ' + text;
  } else {
    $input.value = (existing || '') + text;
  }
  autoResize();
  $input.focus();
  $input.setSelectionRange($input.value.length, $input.value.length);

  // Auto-submit: wait for WebSocket to be ready, then click send
  if (opts.autoSubmit) {
    $input.dispatchEvent(new Event('input', { bubbles: true }));
    const trySubmit = () => {
      const t = activeTab();
      if (t?.ws?.readyState === WebSocket.OPEN) {
        const $send = _panel?.querySelector('#cp-send');
        if ($send) { $send.disabled = false; $send.click(); }
      } else {
        setTimeout(trySubmit, 150);
      }
    };
    setTimeout(trySubmit, 150);
  }
}

/** Attach a file path to the active tab — fetches content and shows chip */
async function _attachPathToTab(tab, fullPath) {
  const fileName = fullPath.split(/[/\\]/).pop() || fullPath;
  try {
    const res = await fetch(`/api/file-content?path=${encodeURIComponent(fullPath)}`);
    if (res.ok) {
      const data = await res.json();
      if (data.content != null) {
        tab.attachedFiles.push({ name: fileName, path: fullPath, content: String(data.content).slice(0, 50000) });
      } else {
        // Binary or unreadable — still attach as path reference
        tab.attachedFiles.push({ name: fileName, path: fullPath, content: `[File: ${fullPath}]` });
      }
    } else {
      tab.attachedFiles.push({ name: fileName, path: fullPath, content: `[File: ${fullPath}]` });
    }
  } catch {
    tab.attachedFiles.push({ name: fileName, path: fullPath, content: `[File: ${fullPath}]` });
  }
  _addPathChip(tab, fileName, fullPath, tab.attachedFiles.length - 1);
  updateAttachBadge();
  const $send = _panel?.querySelector('#cp-send');
  if ($send) $send.disabled = false;
}

/** Add a path chip to the preview area */
function _addPathChip(tab, fileName, fullPath, idx) {
  const preview = _panel?.querySelector('#cp-image-preview');
  if (!preview) return;
  const chip = document.createElement('div');
  chip.className = 'cp-path-chip';
  chip.dataset.fileIdx = idx;
  chip.title = fullPath;
  chip.innerHTML = `
    <span class="cp-path-chip-icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg></span>
    <span class="cp-path-chip-name">${escH(fileName)}</span>
  `;
  const x = document.createElement('button');
  x.className = 'cp-path-chip-x';
  x.textContent = '\u00d7';
  x.addEventListener('click', (e) => {
    e.stopPropagation();
    const i = parseInt(chip.dataset.fileIdx, 10);
    tab.attachedFiles.splice(i, 1);
    chip.remove();
    preview.querySelectorAll('.cp-path-chip, .cp-file-chip').forEach((c, j) => { c.dataset.fileIdx = j; });
    updateAttachBadge();
    const $send = _panel?.querySelector('#cp-send');
    if ($send && !tab.attachedFiles.length && !tab.attachedImages.length && !_panel?.querySelector('#cp-input')?.value.trim()) $send.disabled = true;
  });
  chip.appendChild(x);
  preview.appendChild(chip);
}

// ── Slash command hints ──
let _slashHintIdx = -1;
async function loadSkills() {
  if (_skillsCache) return _skillsCache;
  try {
    const res = await fetch('/api/claude-code/skills').then(r => r.json());
    _skillsCache = (res.skills || []).map(s => ({ name: s.name || s.dirName, description: s.description || '' }));
    const seen = new Set(_skillsCache.map(s => s.name));
    // Merge every built-in slash command from the CLI-parity registry
    for (const b of SLASH_COMMANDS) {
      if (!seen.has(b.name)) { _skillsCache.push({ name: b.name, description: b.desc }); seen.add(b.name); }
    }
    // Extras beyond the SLASH_COMMANDS registry (skills that still appear as `/foo`)
    const extras = [
      // Guesses for before the first session: once the CLI has sent its own
      // command list, one it does not carry is dropped (showSlashHints).
      { name: 'commit', description: 'Stage and commit changes', guess: true },
      { name: 'review-pr', description: 'Review a pull request', guess: true },
      { name: 'simplify', description: 'Review changed code for quality and efficiency', guess: true },
      { name: 'loop', description: 'Run a command on a recurring interval', guess: true },
    ];
    for (const b of extras) { if (!seen.has(b.name)) { _skillsCache.push(b); seen.add(b.name); } }
    try {
      const pc = await fetch('/api/claude-code/plugin-commands').then(r => r.json());
      for (const c of (pc?.commands || [])) {
        if (!c?.name || seen.has(c.name)) continue;
        const label = c.plugin ? `${c.description || ''}${c.description ? ' · ' : ''}(plugin: ${c.plugin})` : (c.description || '');
        _skillsCache.push({ name: c.name, description: label });
        seen.add(c.name);
      }
    } catch {}
    _skillsCache.sort((a, b) => a.name.localeCompare(b.name));
  } catch { _skillsCache = SLASH_COMMANDS.map(c => ({ name: c.name, description: c.desc })); }
  return _skillsCache;
}
// Server-provided slash commands (SDK engine): active tab's commands_list,
// falling back to the cached copy so hints work before the first init.
function _serverSlashCommands() {
  const tab = activeTab();
  let list = tab?.slashCommands;
  if (!list?.length) {
    try { list = JSON.parse(storage.getItem(STOR.commands) || 'null')?.commands; } catch {}
  }
  // Aliases and the builtin marker come along; commands bound to a terminal are left out.
  return normalizeSlashCommands(list, { terminalOnly: tab?.init?.terminalSlashCommands });
}

// The CLI's command list for a tab: commands_list at init, commands_changed
// whenever it changes mid-session (skills discovered while working in a subdirectory).
function _setSlashCommands(tab, commands) {
  if (!Array.isArray(commands) || !commands.length) return;
  tab.slashCommands = commands;
  try { storage.setItem(STOR.commands, JSON.stringify({ at: Date.now(), commands })); } catch {}
}

// Fast mode as the session reports it (init and every result): on, cooling
// down, or off with the reason. Said once per change, when the tab asked for it.
function _noteFastModeState(tab, ev) {
  if (!ev.fast_mode_state) return;
  const before = tab.fastModeState;
  tab.fastModeState = ev.fast_mode_state;
  tab.fastModeReason = ev.fast_mode_disabled_reason || '';
  if (before === tab.fastModeState) return;
  if (tab === activeTab()) renderStatusline(tab);
  if (!normalizeSession(tab.session).fastMode) return;
  if (tab.fastModeState === 'off') appendWarn(tab, `Fast mode is not active${tab.fastModeReason ? `: ${fastModeReason(tab.fastModeReason)}` : ''}.`);
  else if (tab.fastModeState === 'cooldown') appendStatus(tab, 'Fast mode is cooling down: replies run at normal speed for now.');
}

// The CLI changed the permission mode itself (system/status): the tab follows
// what its session reports (_sessionSaysMode), without storing it as the
// default for new tabs.
// (`ev`: the status itself, for what it says beside the mode: whether the
// session may be in Bypass, the mode a switch is under way to, and the
// revision the bridge gave the report.)
function _syncPermissionModeFromCli(tab, mode, modeSeq, ev) {
  if (!mode) return;
  _sessionSaysMode(tab, mode, 'status', { modeSeq, mayBypass: ev?.mayBypass, switching: ev?.switching, modeRev: ev?.modeRev, modeRevOf: ev?.modeRevOf });
}

// A compaction began (PreCompact hook, or the CLI's own status message).
function _compactStarted(tab) {
  tab.compacting = true;
  // One line per compaction: reuse it while this compaction is still running.
  const $msgs = tab.messagesEl;
  if ($msgs) {
    let el = $msgs.querySelector('.msg-compact-status:not(.cp-compact-done)');
    if (!el) {
      el = document.createElement('div');
      el.className = 'msg-status msg-compact-status';
      $msgs.appendChild(el);
    }
    el.textContent = 'Compacting context\u2026';
    if (tab === activeTab()) scrollEnd();
  }
  if (tab === activeTab()) _setCompactingUI(true);
}

async function showSlashHints(filter) {
  const $hints = _panel?.querySelector('#cp-slash-hints');
  if (!$hints) return;
  if (!_skillsCache) await loadSkills();
  if (!_skillsCache) return;
  const q = filter.toLowerCase();
  // Merge: client registry + skills first, then server CLI commands (deduped)
  const serverCommands = _serverSlashCommands();
  const serverNames = new Set(serverCommands.map(c => c.name.toLowerCase()));
  const tabNow = activeTab();
  const local = _skillsCache.filter((s) => {
    if (s.guess && serverNames.size && !serverNames.has(s.name.toLowerCase())) return false;
    const needs = SLASH_COMMANDS.find(c => c.name === s.name)?.needs;
    return !needs || hasCapability(tabNow, needs);
  });
  const seen = new Set(local.map(s => s.name.toLowerCase()));
  const merged = [...local];
  for (const c of serverCommands) {
    if (!seen.has(c.name.toLowerCase())) { seen.add(c.name.toLowerCase()); merged.push(c); }
  }
  // A bare "/" lists every command, as the CLI does; typed text matches by
  // name, or by an alias (/cost finds /usage).
  const matches = q ? matchSlashCommands(merged, q) : listSlashCommands(merged);
  if (!matches.length) { hideSlashHints(); return; }
  // The whole list scrolls inside the space above the input, so a long one
  // never leaves the panel.
  // (Measured on the parent: the menu itself is not laid out while closed.)
  const anchor = $hints.parentElement;
  const room = anchor && _panel ? anchor.getBoundingClientRect().top - _panel.getBoundingClientRect().top : 0;
  $hints.style.maxHeight = `${slashMenuMaxHeight(room)}px`;
  $hints.scrollTop = 0;
  $hints.innerHTML = '';
  matches.forEach((s, i) => {
    const el = document.createElement('div');
    el.className = 'cp-slash-item' + (i === 0 ? ' active' : '');
    el.innerHTML = `<div class="cp-slash-name">/${esc(s.name)}${s.via ? `<span class="cp-slash-arg">alias /${esc(s.via)}</span>` : ''}${s.argumentHint ? `<span class="cp-slash-arg">${esc(s.argumentHint)}</span>` : ''}</div><div class="cp-slash-desc">${esc(s.description)}</div>`;
    el.addEventListener('click', () => {
      const $input = _panel?.querySelector('#cp-input');
      if ($input) { $input.value = '/' + s.name + ' '; $input.focus(); }
      hideSlashHints();
    });
    $hints.appendChild(el);
  });
  _slashHintIdx = 0;
  $hints.classList.add('open');
}
function hideSlashHints() {
  const $hints = _panel?.querySelector('#cp-slash-hints');
  if ($hints) { $hints.classList.remove('open'); $hints.innerHTML = ''; }
  _slashHintIdx = -1;
}
function navigateSlashHints(dir) {
  const $hints = _panel?.querySelector('#cp-slash-hints');
  if (!$hints) return;
  const items = $hints.querySelectorAll('.cp-slash-item');
  if (!items.length) return;
  items[_slashHintIdx]?.classList.remove('active');
  _slashHintIdx = Math.max(0, Math.min(items.length - 1, _slashHintIdx + dir));
  items[_slashHintIdx]?.classList.add('active');
  // A long list scrolls: the highlighted row stays in view.
  items[_slashHintIdx]?.scrollIntoView?.({ block: 'nearest' });
}
function acceptSlashHint() {
  const $hints = _panel?.querySelector('#cp-slash-hints');
  if (!$hints) return false;
  const active = $hints.querySelector('.cp-slash-item.active');
  if (!active) return false;
  active.click();
  return true;
}

// ── Image preview helpers ──
function addImagePreview(dataUrl, idx) {
  const preview = _panel?.querySelector('#cp-image-preview');
  if (!preview) return;
  const thumb = document.createElement('div');
  thumb.className = 'cp-thumb';
  thumb.dataset.idx = idx;
  const img = document.createElement('img');
  img.src = dataUrl;
  const x = document.createElement('button');
  x.className = 'cp-thumb-x';
  x.textContent = '\u00d7';
  x.addEventListener('click', (e) => {
    e.stopPropagation();
    const tab = activeTab();
    if (!tab) return;
    const i = parseInt(thumb.dataset.idx, 10);
    tab.attachedImages.splice(i, 1);
    thumb.remove();
    preview.querySelectorAll('.cp-thumb').forEach((t, j) => { t.dataset.idx = j; });
    updateAttachBadge();
    const $send = _panel?.querySelector('#cp-send');
    if ($send && !tab.attachedImages.length && !_panel?.querySelector('#cp-input')?.value.trim()) $send.disabled = true;
  });
  thumb.append(img, x);
  preview.appendChild(thumb);
}

function addFilePreview(name, idx) {
  const preview = _panel?.querySelector('#cp-image-preview');
  if (!preview) return;
  const chip = document.createElement('div');
  chip.className = 'cp-file-chip';
  chip.dataset.fileIdx = idx;
  const label = document.createElement('span');
  label.className = 'cp-file-chip-name';
  label.textContent = name.length > 18 ? name.slice(0, 15) + '...' : name;
  label.title = name;
  const x = document.createElement('button');
  x.className = 'cp-file-chip-x';
  x.textContent = '\u00d7';
  x.addEventListener('click', (e) => {
    e.stopPropagation();
    const tab = activeTab();
    if (!tab) return;
    const i = parseInt(chip.dataset.fileIdx, 10);
    tab.attachedFiles.splice(i, 1);
    chip.remove();
    preview.querySelectorAll('.cp-file-chip').forEach((c, j) => { c.dataset.fileIdx = j; });
    updateAttachBadge();
    const $send = _panel?.querySelector('#cp-send');
    if ($send && !tab.attachedFiles.length && !tab.attachedImages.length && !_panel?.querySelector('#cp-input')?.value.trim()) $send.disabled = true;
  });
  chip.append(label, x);
  preview.appendChild(chip);
}

function handleImageDrop(e) {
  e.preventDefault();
  e.stopPropagation();
  _panel?.querySelector('.cp-drop-overlay')?.remove();
  const files = e.dataTransfer?.files;
  if (!files) return;
  const tab = activeTab();
  if (!tab) return;
  for (const file of files) {
    if (!file.type.startsWith('image/')) continue;
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = reader.result;
      const base64 = dataUrl.split(',')[1];
      const mediaType = file.type;
      tab.attachedImages.push({ base64, mediaType });
      updateAttachBadge();
      addImagePreview(dataUrl, tab.attachedImages.length - 1);
      const $send = _panel?.querySelector('#cp-send');
      if ($send) $send.disabled = false;
    };
    reader.readAsDataURL(file);
  }
}

// ── Prompt history (per-tab, Up/Down recall + Ctrl+R reverse search) ──
function _pushPromptHistory(tab, text) {
  if (!tab || !text) return;
  const t = text.trim();
  if (!t) return;
  if (tab.promptHistory[tab.promptHistory.length - 1] === t) return; // dedup consecutive
  tab.promptHistory.push(t);
  if (tab.promptHistory.length > 200) tab.promptHistory.shift();
  tab.promptHistoryIdx = -1;
}
function _navigatePromptHistory(tab, dir, $input) {
  if (!tab?.promptHistory?.length || !$input) return false;
  if (tab.promptHistoryIdx === -1 && dir < 0) {
    tab.promptHistoryIdx = tab.promptHistory.length - 1;
  } else {
    tab.promptHistoryIdx = Math.min(tab.promptHistory.length - 1, Math.max(-1, tab.promptHistoryIdx + dir));
  }
  if (tab.promptHistoryIdx === -1) { $input.value = ''; }
  else { $input.value = tab.promptHistory[tab.promptHistoryIdx] || ''; }
  autoResize();
  return true;
}

// ── Ctrl+R reverse-search modal ──
function _openReverseSearch() {
  const tab = activeTab(); if (!tab) return;
  if (_panel.querySelector('.cp-rsearch')) return;
  const $input = _panel.querySelector('#cp-input');
  const modal = document.createElement('div');
  modal.className = 'cp-rsearch';
  modal.innerHTML = `
    <div class="cp-rsearch-inner">
      <div class="cp-rsearch-header">↑↓ navigate · Enter accept · Esc cancel</div>
      <input class="cp-rsearch-input" placeholder="Reverse-i-search: type to search history" autofocus>
      <div class="cp-rsearch-results"></div>
    </div>`;
  _panel.appendChild(modal);
  const $q = modal.querySelector('.cp-rsearch-input');
  const $list = modal.querySelector('.cp-rsearch-results');
  let selected = 0;
  const hist = tab.promptHistory.slice().reverse();
  const render = (query) => {
    const q = query.toLowerCase();
    const matches = q ? hist.filter(h => h.toLowerCase().includes(q)) : hist;
    $list.innerHTML = matches.slice(0, 30).map((h, i) => `<div class="cp-rsearch-row${i===selected?' active':''}" data-idx="${Number(i)}">${esc(h.slice(0,200))}</div>`).join('') || '<div class="cp-rsearch-empty">No matches</div>';
    return matches;
  };
  let matches = render('');
  $q.addEventListener('input', () => { selected = 0; matches = render($q.value); });
  $q.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { modal.remove(); $input?.focus(); }
    else if (e.key === 'Enter') { if (matches[selected]) { $input.value = matches[selected]; autoResize(); } modal.remove(); $input?.focus(); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); selected = Math.min(matches.length - 1, selected + 1); render($q.value); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); selected = Math.max(0, selected - 1); render($q.value); }
  });
  $list.addEventListener('click', (e) => {
    const row = e.target.closest('.cp-rsearch-row');
    if (!row) return;
    const i = +row.dataset.idx;
    if (matches[i]) { $input.value = matches[i]; autoResize(); }
    modal.remove(); $input?.focus();
  });
}

// ── @file autocomplete (uses /api/project-files with recursive search) ──
let _fileSuggestReq = 0;
async function _fetchFileSuggest(projectPath, query) {
  if (!projectPath) return [];
  const q = (query || '').trim();
  try {
    const url = '/api/project-files?' + new URLSearchParams({ path: projectPath, search: q || 'a' });
    const res = await fetch(url).then(r => r.ok ? r.json() : null);
    if (!res?.items) return [];
    return res.items
      .filter(it => it.type === 'file')
      .map(it => (it.path || it.name || '').replace(/^\//, ''))
      .slice(0, 20);
  } catch { return []; }
}
async function _showFileHints(query) {
  const $hints = _panel?.querySelector('#cp-slash-hints');
  const tab = activeTab();
  if (!$hints || !tab?.project) { hideSlashHints(); return; }
  const reqId = ++_fileSuggestReq;
  const matches = await _fetchFileSuggest(tab.project, query);
  if (reqId !== _fileSuggestReq) return; // stale
  if (!matches.length) { hideSlashHints(); return; }
  $hints.innerHTML = matches.map((p, i) => `<div class="cp-slash-item${i===0?' active':''}" data-file="${esc(p)}"><div class="cp-slash-name">@${esc(p.split('/').pop())}</div><div class="cp-slash-desc">${esc(p)}</div></div>`).join('');
  $hints.querySelectorAll('.cp-slash-item').forEach(el => el.addEventListener('click', () => {
    const $input = _panel?.querySelector('#cp-input');
    if (!$input) return;
    const val = $input.value;
    const at = val.lastIndexOf('@');
    if (at >= 0) $input.value = val.slice(0, at) + '@' + el.dataset.file + ' ';
    $input.focus(); hideSlashHints(); autoResize();
  }));
  _slashHintIdx = 0;
  $hints.classList.add('open');
  $hints.dataset.mode = 'file';
}

// ── Todo slide-out dock (TodoWrite tool visualization) ──
function renderTodoWidget(tab) {
  if (!tab?.messagesEl || !_panel) return;
  let dock = _panel.querySelector('.cp-todo-dock');

  if (!tab.todos?.length) { dock?.remove(); return; }

  if (!dock) {
    dock = document.createElement('div');
    dock.className = 'cp-todo-dock cp-todo-dock--left';
    _panel.appendChild(dock);
  }

  const doneN  = tab.todos.filter(t => t.status === 'completed').length;
  const totalN = tab.todos.length;
  const inProg = tab.todos.find(t => t.status === 'in_progress');
  const isOpen = !!tab.todosVisible;
  dock.classList.toggle('is-open', isOpen);

  dock.innerHTML = `
    <button class="cp-todo-tag" title="${isOpen ? 'Hide' : 'Show'} TODOs (Ctrl+T)">
      <span class="cp-todo-tag-ic">${inProg ? '◐' : '✓'}</span>
      <span class="cp-todo-tag-count">${doneN}/${totalN}</span>
      ${inProg ? '<span class="cp-todo-tag-pulse"></span>' : ''}
    </button>
    <div class="cp-todo-drawer">
      <div class="cp-todo-head">
        <span class="cp-todo-title">TODOs</span>
        <span class="cp-todo-count">${doneN}/${totalN}</span>
        <button class="cp-todo-hide" title="Collapse (Ctrl+T)">×</button>
      </div>
      <div class="cp-todo-list">
        ${tab.todos.map(t => {
          const ic = t.status === 'completed' ? '✓' : (t.status === 'in_progress' ? '◐' : '○');
          const cls = t.status === 'completed' ? 'done' : (t.status === 'in_progress' ? 'prog' : 'pend');
          const label = t.status === 'in_progress' ? (t.activeForm || t.content) : t.content;
          return `<div class="cp-todo-item cp-todo-${cls}"><span class="cp-todo-ic">${ic}</span><span class="cp-todo-txt">${esc(label || '')}</span></div>`;
        }).join('')}
      </div>
      ${inProg ? `<div class="cp-todo-foot">Active: ${esc(inProg.activeForm || inProg.content)}</div>` : ''}
    </div>`;

  dock.querySelector('.cp-todo-tag')?.addEventListener('click', () => {
    tab.todosVisible = !tab.todosVisible;
    renderTodoWidget(tab);
  });
  dock.querySelector('.cp-todo-hide')?.addEventListener('click', (e) => {
    e.stopPropagation();
    tab.todosVisible = false;
    renderTodoWidget(tab);
  });
}

// ── View mode cycling (normal / transcript / focus) ──
function _applyViewMode(tab) {
  if (!tab?.messagesEl) return;
  const $msgs = tab.messagesEl;
  $msgs.classList.remove('cp-view-transcript', 'cp-view-focus');
  if (tab.viewMode === 'transcript') $msgs.classList.add('cp-view-transcript');
  else if (tab.viewMode === 'focus') $msgs.classList.add('cp-view-focus');
}

function populateViewDropdown($dd, tab) {
  if (!$dd || !tab) return;
  const menu = $dd.querySelector('.cp-dd-menu');
  const label = $dd.querySelector('.cp-dd-label');
  if (!menu || !label) return;
  const mode = tab.viewMode || 'normal';
  menu.innerHTML = '';
  label.textContent = VIEW_MODE_LABELS[mode] || mode;
  $dd.classList.add('has-value');
  $dd._value = mode;
  for (const v of VIEW_MODES) {
    const el = document.createElement('div');
    el.className = 'cp-dd-item' + (v === mode ? ' selected' : '');
    el.dataset.value = v;
    el.textContent = VIEW_MODE_LABELS[v] || v;
    el.addEventListener('click', () => {
      const t = activeTab();
      if (!t) return;
      if (v === t.viewMode) { $dd.classList.remove('open'); return; }
      t.viewMode = v;
      _applyViewMode(t);
      populateViewDropdown($dd, t);
      $dd.classList.remove('open');
    });
    menu.appendChild(el);
  }
}

// ── Permission-mode dropdown (project bar) ──
let _sdkModelsSeen = null; // the last model list a session reported (which models support auto mode)
const MODE_CONTROL_TOOLTIP = 'Permission mode (Shift+Tab cycles)';

function populateModeDropdown($dd, tab) {
  if (!$dd || !tab) return;
  // Hidden until the bridge said hello on the tab's socket, and while the tab
  // shows a running automation: that run lives in the loop runtime, and the
  // mode of this tab's own session would not reach it. Once the run has ended,
  // what the user sends here runs in this tab's session, in the mode picked here.
  $dd.hidden = !tab.sdkMode || !!tab.automationActive;
  if ($dd.hidden) return;
  const menu = $dd.querySelector('.cp-dd-menu');
  const label = $dd.querySelector('.cp-dd-label');
  if (!menu || !label) return;
  // The tab's pick, or that it follows the user's settings (and the mode they
  // gave its session, once known); and whether its session is or may still be
  // in Bypass (controlFacts() in cp/cp-permission-model.js).
  const facts = controlFacts(tab, { settingsPick: hasCapability(tab, 'permission_modes_v2'), ..._modeBridge(tab) });
  const mode = facts.mode;
  const bypass = _bypassOffer(tab);
  // What the control says: the mode, and that tools run without asking when
  // the tab is in Bypass or the Auto-approve toggle is on.
  const shown = modeControl({ ...facts, autoApprove: _autoAcceptAll });
  menu.innerHTML = '';
  label.textContent = shown.text;
  // The label is sized to its text (cp-styles.js); short of room, the ellipsis
  // takes its end and never the part it keeps ("Bypass", the mode after the
  // arrow). The tooltip has it in full, and says when the settings ask for a
  // mode the session did not get.
  $dd.style.setProperty('--cp-mode-keep', String(shown.keep.length));
  $dd.dataset.tooltip = modeTooltip(shown, { fallback: MODE_CONTROL_TOOLTIP, note: settingsModeNote(facts, _settingsAsk(tab)) });
  $dd.classList.add('has-value');
  $dd.classList.remove(...PERMISSION_MODES.map(m => `cp-mode-${m}`));
  $dd.classList.add(`cp-mode-${mode}`);
  $dd.classList.toggle('cp-mode-unasked', shown.state === 'bypass' || shown.state === 'autoapprove');
  $dd._value = mode;
  _refreshBypassPolicy(tab);
  // Don't Ask and Auto need a bridge that accepts them; Auto also needs a model
  // that supports it (the session's own model list says so).
  if (tab.sessionInfo?.models?.length) _sdkModelsSeen = tab.sessionInfo.models;
  const offered = permissionModesFor({
    extended: hasCapability(tab, 'permission_modes_v2'),
    autoSupported: autoModeSupported(tab.sessionInfo?.models || _sdkModelsSeen || _models, tab.mainModel || _getModelId()),
    current: facts.follows && !facts.known ? '' : mode,
  });
  for (const m of offered) {
    const el = document.createElement('div');
    el.className = 'cp-dd-item' + (m === mode && !facts.follows ? ' selected' : '');
    el.dataset.value = m;
    el.textContent = MODE_LABELS[m] || m;
    el.title = MODE_HINTS[m] || '';
    // Bypass that cannot be taken (turned off in the user's settings, or a
    // server that was not restarted) is listed, not offered: with the reason.
    const blocked = m === BYPASS_MODE && !bypass.available;
    if (blocked) {
      el.classList.add('cp-dd-disabled');
      el.setAttribute('aria-disabled', 'true');
      el.title = bypass.reason;
      const note = document.createElement('span');
      note.className = 'cp-dd-item-note';
      note.textContent = bypass.note;
      el.appendChild(note);
    }
    el.addEventListener('click', () => {
      const t = activeTab();
      if (!t) return;
      $dd.classList.remove('open');
      if (blocked) { appendWarn(t, bypass.reason); return; }
      // Every choice is a pick, also of the mode the control already shows: a
      // tab that never picked one follows the settings until it does.
      setPermissionModeUI(t, m);
    });
    menu.appendChild(el);
  }
}

// ── Hook event activity strip (synthetic hook events from stream) ──
// The hooks that really ran (system/hook_response), when the session sends them.
// From then on the strip shows those and the client-side guesses are dropped.
function _recordRealHook(tab, entry) {
  if (!tab || !entry) return;
  if (!tab._realHooks) { tab._realHooks = true; tab.hookEvents = []; }
  tab.hookEvents.push({ ...entry, at: Date.now() });
  if (tab.hookEvents.length > 60) tab.hookEvents.shift();
  renderHookStrip(tab);
}

function recordHookEvent(tab, event, detail = '') {
  if (!tab || tab._replaying) return; // a replayed transcript is not activity
  if (tab._realHooks) return;         // the session reports its real hook events
  tab.hookEvents = tab.hookEvents || [];
  tab.hookEvents.push({ event, detail, at: Date.now() });
  if (tab.hookEvents.length > 30) tab.hookEvents.shift();
  renderHookStrip(tab);
}
function renderHookStrip(tab) {
  if (!tab?.messagesEl) return;
  const parent = tab.messagesEl.parentElement?.parentElement;
  if (!parent) return;
  let strip = parent.querySelector('.cp-hook-strip');
  if (!tab.hookStripVisible) { strip?.remove(); return; }
  if (!strip) {
    strip = document.createElement('div');
    strip.className = 'cp-hook-strip';
    tab.messagesEl.parentElement.after(strip);
  }
  const recent = tab.hookEvents.slice(-6);
  // A real hook's output is hook-authored text: cut short, and only in the tooltip.
  strip.innerHTML = `<div class="cp-hook-strip-title">Hook events</div>` + recent.map(h =>
    `<div class="cp-hook-ev${h.outcome && h.outcome !== 'success' ? ` cp-hook-${classToken(h.outcome)}` : ''}" title="${esc(h.output ? `${h.detail}\n\n${h.output}` : h.detail)}"><span class="cp-hook-dot"></span><span class="cp-hook-name">${esc(h.event)}</span>${h.detail ? `<span class="cp-hook-detail">${esc(h.detail.slice(0,60))}</span>` : ''}</div>`
  ).join('');
}

// ── MCP call collapse (group adjacent same-name MCP tool cards) ──
// Only collapses a run of identical MCP calls that are GENUINE consecutive DOM
// siblings within the same .msg-content turn. A flat document-wide NodeList is
// NOT adjacency: two same-named cards in different turns (e.g. a `remember` early
// and another `remember` later) would otherwise be treated as a group and the
// second hidden, making it "blink then disappear". The pass also clears stale
// collapse state first so it is idempotent and self-healing across re-renders.
function collapseAdjacentMcpTools($msgs) {
  if (!$msgs) return;
  // Reset prior collapse state so cards never stay hidden once they no longer
  // qualify (turn boundaries shift as the DOM re-renders).
  $msgs.querySelectorAll('.tool-card.cp-mcp-collapsed').forEach(c => c.classList.remove('cp-mcp-collapsed'));
  $msgs.querySelectorAll('.tool-mcp-badge').forEach(b => b.remove());
  const cards = $msgs.querySelectorAll('.tool-card[data-tool-name^="mcp__"]');
  if (cards.length < 2) return;
  let group = [];
  const flush = () => {
    if (group.length < 2) { group = []; return; }
    const first = group[0];
    // The badge shows the calls it folds away and folds them again (_onMessagesClick):
    // what each of them did stays one click away.
    const open = first.dataset.mcpOpen === '1';
    const badge = document.createElement('button');
    badge.type = 'button';
    badge.className = 'tool-mcp-badge';
    badge.textContent = `×${group.length}`;
    badge.setAttribute('aria-expanded', open ? 'true' : 'false');
    badge.title = open ? 'Fold the repeated calls' : `Show all ${group.length} calls`;
    const hdr = first.querySelector('.tool-hdr');
    if (hdr) hdr.insertBefore(badge, hdr.querySelector(':scope > .tool-chevron'));
    if (!open) for (let i = 1; i < group.length; i++) group[i].classList.add('cp-mcp-collapsed');
    group = [];
  };
  // True if `c` is the next tool-card sibling after `prev` (same parent, only
  // tool-cards between them) — i.e. part of one contiguous run in one turn.
  const isContiguous = (prev, c) => {
    if (!prev || prev.parentNode !== c.parentNode) return false;
    let n = prev.nextElementSibling;
    while (n && n !== c) {
      if (!n.classList.contains('tool-card')) return false;
      n = n.nextElementSibling;
    }
    return n === c;
  };
  let prev = null;
  for (const c of cards) {
    if (prev && c.dataset.toolName === prev.dataset.toolName && isContiguous(prev, c)) {
      group.push(c);
    } else {
      flush();
      group = [c];
    }
    prev = c;
  }
  flush();
}

function wireEvents() {
  const $input = _panel.querySelector('#cp-input');
  const $send = _panel.querySelector('#cp-send');
  const $project = _panel.querySelector('#cp-project');
  const $model = _panel.querySelector('#cp-model');
  const $branch = _panel.querySelector('#cp-branch');
  const $close = _panel.querySelector('.cp-close-btn');
  const $minimize = _panel.querySelector('.cp-minimize-btn');
  const $slide = _panel.querySelector('.cp-slide-btn');
  _mountAccountMenu();
  // Any window or surface changed an account (signed in, a key saved, its mode, renamed, added,
  // removed): the account menu re-reads the list, and the tabs on it re-check sign-in.
  on('sync:claude:accounts-changed', (msg) => {
    _loadClaudeAccounts({ force: true }).catch(() => {});
    for (const t of _tabs) if (!msg?.accountId || serverAccountId(t.accountId) === msg.accountId) void t.terminalAuthView?.refresh();
  });
  const $new = _panel.querySelector('.cp-new-btn');
  _panel.querySelector('#cp-bg-btn')?.addEventListener('click', () => { const tab = activeTab(); if (tab) _toggleBgView(tab); });

  const $brand = _panel.querySelector('.cp-brand');
  if ($brand) $brand.addEventListener('click', () => window.open('https://claude.ai/settings/usage', '_blank'));

  $input.addEventListener('input', async () => {
    autoResize();
    const tab = activeTab();
    if (tab?.running) {
      _updateSendIcon($send, $input);
    } else {
      $send.disabled = !$input.value.trim() && !tab?.attachedImages.length && !tab?.attachedFiles.length;
    }
    // Reset history navigation when user types
    if (tab) tab.promptHistoryIdx = -1;
    // Slash command hints
    const text = $input.value;
    if (text.startsWith('/') && !text.includes('\n')) {
      const cmd = text.slice(1).split(/\s/)[0];
      if (!text.includes(' ')) { showSlashHints(cmd); } else { hideSlashHints(); }
      return;
    }
    // @file autocomplete — trigger when caret is after an @token without space
    const caret = $input.selectionStart ?? text.length;
    const head = text.slice(0, caret);
    const atMatch = head.match(/(^|\s)@([^\s]*)$/);
    if (atMatch) {
      _showFileHints(atMatch[2]);
      return;
    }
    hideSlashHints();
  });
  $input.addEventListener('keydown', (e) => {
    const tab = activeTab();
    // Slash hint navigation
    const $hints = _panel?.querySelector('#cp-slash-hints');
    if ($hints?.classList.contains('open')) {
      if (e.key === 'ArrowDown') { e.preventDefault(); navigateSlashHints(1); return; }
      if (e.key === 'ArrowUp') { e.preventDefault(); navigateSlashHints(-1); return; }
      if (e.key === 'Tab') { e.preventDefault(); acceptSlashHint(); return; }
      if (e.key === 'Escape') { e.preventDefault(); hideSlashHints(); return; }
      if (e.key === 'Enter') {
        // Accept hint on Enter when a slash match is visible and input is only "/cmd..."
        const text = $input.value;
        if (text.startsWith('/') && !text.includes(' ') && acceptSlashHint()) { e.preventDefault(); return; }
      }
    }
    // A first character in an idle tab: start its CLI process ahead of the message.
    if (tab && e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey && !$input.value) _maybeWarm(tab, e.key);
    // Tab on an empty input takes the suggested next prompt.
    if (e.key === 'Tab' && !e.shiftKey && tab?.suggestion && !$input.value) {
      e.preventDefault();
      _acceptSuggestion(tab);
      return;
    }
    // Up/Down prompt history (only when input is empty or already navigating)
    if (tab && (e.key === 'ArrowUp' || e.key === 'ArrowDown') && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
      const navigating = tab.promptHistoryIdx !== -1;
      const emptyOrAtBoundary = !$input.value.trim() || navigating;
      if (emptyOrAtBoundary) {
        if (_navigatePromptHistory(tab, e.key === 'ArrowUp' ? -1 : 1, $input)) {
          e.preventDefault();
          return;
        }
      }
    }
    // Ctrl+R reverse search — disabled (conflicts with browser reload)
    // if (e.key === 'r' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); _openReverseSearch(); return; }
    // Ctrl+O cycle view mode
    if (e.key === 'o' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      if (!tab) return;
      const i = VIEW_MODES.indexOf(tab.viewMode || 'normal');
      tab.viewMode = VIEW_MODES[(i + 1) % VIEW_MODES.length];
      _applyViewMode(tab);
      populateViewDropdown(_panel?.querySelector('#cp-view'), tab);
      return;
    }
    // Ctrl+T toggle todo widget
    if (e.key === 't' && (e.ctrlKey || e.metaKey) && !e.shiftKey) {
      e.preventDefault();
      if (!tab) return;
      tab.todosVisible = !tab.todosVisible;
      renderTodoWidget(tab);
      return;
    }
    // Ctrl+Shift+H toggle hook activity strip
    if ((e.key === 'h' || e.key === 'H') && (e.ctrlKey || e.metaKey) && e.shiftKey) {
      e.preventDefault();
      if (!tab) return;
      tab.hookStripVisible = !tab.hookStripVisible;
      renderHookStrip(tab);
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); hideSlashHints(); send(); }
    // Shift+Enter while running = /btw interrupt (otherwise default newline behavior)
    if (e.key === 'Enter' && e.shiftKey && tab?.running && $input.value.trim()) { e.preventDefault(); hideSlashHints(); send({ shift: true }); return; }
    // Shift+Tab to toggle plan mode
    if (e.key === 'Tab' && e.shiftKey) {
      e.preventDefault();
      if (!tab) return;
      // CLI parity: Shift+Tab cycles default → acceptEdits → plan → default.
      // Bypass is never part of the cycle: it is picked in the mode control.
      const cycle = ['default', 'acceptEdits', 'plan'];
      const next = cycle[(cycle.indexOf(tab.permissionMode) + 1) % cycle.length] || 'default';
      setPermissionModeUI(tab, next);
      return;
    }
    // Ctrl+L to clear
    if (e.key === 'l' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); if (tab?.messagesEl) tab.messagesEl.innerHTML = ''; }
    // Escape — double-tap to undo last exchange; single-tap to abort (when running)
    if (e.key === 'Escape') {
      if (tab?.running && !$input.value.trim()) { tab.ws?.send(JSON.stringify({ type: 'abort' })); return; }
      const now = Date.now();
      if (tab && now - (tab.lastEscAt || 0) < 600) {
        // Undo visually: remove trailing user + assistant pair from messages
        const $msgs = tab.messagesEl;
        if ($msgs) {
          const kids = [...$msgs.children];
          let removed = 0;
          for (let i = kids.length - 1; i >= 0 && removed < 2; i--) {
            const n = kids[i];
            if (n.classList.contains('msg-user') || n.classList.contains('msg-assistant')) { n.remove(); removed++; }
            else if (removed === 0) n.remove();
          }
          if (removed) appendStatus(tab, 'Undid last exchange (visual only — session memory unchanged).');
        }
        tab.lastEscAt = 0;
      } else if (tab) {
        tab.lastEscAt = now;
      }
    }
  });
  // Shift key visual hint: swap queue icon ↔ /btw arrow while shift held
  $input.addEventListener('keydown', (e) => {
    if (e.key === 'Shift' && activeTab()?.running) _updateSendIcon($send, $input, true);
  });
  $input.addEventListener('keyup', (e) => {
    if (e.key === 'Shift' && activeTab()?.running) _updateSendIcon($send, $input, false);
  });
  $send.addEventListener('click', send);

  // Queue tray event wiring
  const $queueTray = _panel.querySelector('#cp-queue-tray');
  if ($queueTray) {
    $queueTray.querySelector('.cp-queue-header').addEventListener('click', (e) => {
      // Don't toggle expand when clicking action buttons
      if (e.target.closest('.cp-queue-actions')) return;
      const tab = activeTab();
      if (!tab) return;
      tab.queueExpanded = !tab.queueExpanded;
      $queueTray.classList.toggle('expanded', tab.queueExpanded);
    });
    $queueTray.querySelector('.cp-queue-pause').addEventListener('click', (e) => {
      e.stopPropagation();
      const tab = activeTab();
      if (tab) pauseQueue(tab);
    });
    $queueTray.querySelector('.cp-queue-clear').addEventListener('click', (e) => {
      e.stopPropagation();
      const tab = activeTab();
      if (tab) clearQueue(tab);
    });
  }

  $close.addEventListener('click', () => closeTab(_activeTabIdx));
  $slide.addEventListener('click', () => toggleClaudePanel());
  $minimize.addEventListener('click', () => {
    if (_visible) toggleClaudePanel();
  });

  // Image paste — capture images from clipboard with thumbnail preview
  $input.addEventListener('paste', (e) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    for (const item of items) {
      if (!item.type.startsWith('image/')) continue;
      e.preventDefault();
      const blob = item.getAsFile();
      if (!blob) continue;
      const reader = new FileReader();
      reader.onload = () => {
        const tab = activeTab();
        if (!tab) return;
        const dataUrl = reader.result;
        const base64 = dataUrl.split(',')[1];
        const mediaType = item.type;
        tab.attachedImages.push({ base64, mediaType });
        updateAttachBadge();
        addImagePreview(dataUrl, tab.attachedImages.length - 1);
        $send.disabled = false;
      };
      reader.readAsDataURL(blob);
    }
  });

  // Image drag-and-drop
  const $bottom = _panel.querySelector('.cp-bottom');
  let dragCounter = 0;
  $bottom.addEventListener('dragenter', (e) => {
    e.preventDefault();
    dragCounter++;
    if (dragCounter === 1) {
      const overlay = document.createElement('div');
      overlay.className = 'cp-drop-overlay';
      overlay.textContent = 'Drop images here';
      $bottom.style.position = 'relative';
      $bottom.appendChild(overlay);
    }
  });
  $bottom.addEventListener('dragleave', (e) => {
    e.preventDefault();
    dragCounter--;
    if (dragCounter <= 0) { dragCounter = 0; $bottom.querySelector('.cp-drop-overlay')?.remove(); }
  });
  $bottom.addEventListener('dragover', (e) => e.preventDefault());
  $bottom.addEventListener('drop', (e) => { dragCounter = 0; handleImageDrop(e); });

  // File attachment
  const $attach = _panel.querySelector('#cp-attach');
  if ($attach) {
    const fileInput = document.createElement('input');
    fileInput.type = 'file'; fileInput.multiple = true; fileInput.style.display = 'none';
    fileInput.accept = 'image/*,text/*,.js,.ts,.jsx,.tsx,.py,.rb,.go,.rs,.java,.c,.cpp,.h,.css,.html,.json,.yaml,.yml,.toml,.md,.sh,.sql,.xml,.csv';
    document.body.appendChild(fileInput);
    $attach.addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', async () => {
      const tab = activeTab();
      if (!tab) return;
      for (const file of fileInput.files) {
        // Images → attach as image (base64), same as paste/drop
        if (file.type.startsWith('image/')) {
          const reader = new FileReader();
          reader.onload = () => {
            const dataUrl = reader.result;
            const base64 = dataUrl.split(',')[1];
            const mediaType = file.type;
            tab.attachedImages.push({ base64, mediaType });
            updateAttachBadge();
            addImagePreview(dataUrl, tab.attachedImages.length - 1);
            $send.disabled = false;
          };
          reader.readAsDataURL(file);
          continue;
        }
        // Text/code files
        if (!_isTextFile(file.name)) {
          appendStatus(tab, `Skipped "${file.name}" — only text/code or image files supported`);
          continue;
        }
        if (file.size > 100000) {
          appendStatus(tab, `Skipped "${file.name}" — file too large (${Math.round(file.size/1024)}KB, max 100KB)`);
          continue;
        }
        const text = await file.text();
        tab.attachedFiles.push({ name: file.name, content: text.slice(0, 50000) });
        addFilePreview(file.name, tab.attachedFiles.length - 1);
      }
      updateAttachBadge();
      $send.disabled = false;
      fileInput.value = '';
    });
  }
  $new.addEventListener('click', () => {
    if (openAnotherSidepanelSession(PANEL_OWNER, 'claude', { project: activeTab()?.project || '' })) return;
    if (_tabs.length >= MAX_TABS) { appendStatus(activeTab(), 'Max sessions reached — close one first.'); return; }
    createTab(null, 'New chat');
    promptNameNewSession();
  });

  // Think intensity toggle
  const $think = _panel.querySelector('#cp-think-toggle');
  if ($think) {
    // Build dot elements (5 dots for the 5 non-off levels)
    const dotsWrap = $think.querySelector('.cp-think-dots');
    dotsWrap.innerHTML = '<i></i><i></i><i></i><i></i><i></i>';
    // Restore from storage
    const savedEffort = storage.getItem(STOR.effort) || 'off';
    _setEffort($think, savedEffort);
    $think.addEventListener('click', () => {
      // Cycle only through what the selected model supports.
      const levels = _effortLevelsForModel();
      if (levels.length < 2) return;
      const cur = $think.dataset.effort || 'off';
      const idx = levels.indexOf(cur);
      const next = levels[(idx + 1) % levels.length];
      _setEffort($think, next);
      storage.setItem(STOR.effort, next);
      const tab = activeTab();
      if (tab) { tab.effort = next; saveTabs(); }
    });
  }

  // Effort support is per-model — re-gate the Think toggle when the model changes.
  $model?.addEventListener('change', () => _syncThinkAvailability({ announce: true }));

  // Plan mode toggle
  const $plan = _panel.querySelector('#cp-plan-toggle');
  if ($plan) {
    $plan.addEventListener('click', () => {
      const tab = activeTab();
      if (!tab) return;
      // On is the user's pick of Plan; off goes back to the mode the tab was in before plan mode.
      if (tab.planMode) _leavePlanUI(tab, { announce: false }); else setPermissionModeUI(tab, 'plan', { announce: false });
    });
  }

  // Auto-approve toggle: the page answers permission requests itself (see
  // _autoAcceptAll). It is not a permission mode and switches none: Bypass is
  // picked in the mode control. That control says when this is on, so nobody
  // expects to be asked.
  const $auto = _panel.querySelector('#cp-auto-toggle');
  if ($auto) {
    _autoAcceptAll = storage.getItem(STOR.autoAccept) === 'true';
    $auto.classList.toggle('active', _autoAcceptAll);
    $auto.addEventListener('click', () => {
      _autoAcceptAll = !_autoAcceptAll;
      $auto.classList.toggle('active', _autoAcceptAll);
      storage.setItem(STOR.autoAccept, _autoAcceptAll);
      const tab = activeTab();
      if (tab) {
        populateModeDropdown(_panel?.querySelector('#cp-mode'), tab);
        if (_autoAcceptAll) appendWarn(tab, 'Auto-approve is on: permission requests are answered Allow without a card, in every tab.');
        else appendStatus(tab, 'Auto-approve is off: permission requests are shown again.');
      }
    });
  }

  // Permission mode lives in the project-bar dropdown (#cp-mode); Shift+Tab still cycles.

  // ── Voice input (push-to-talk via Web Speech API) ──
  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  const $mic = _panel.querySelector('#cp-mic');
  if (!SpeechRecognition || !$mic) {
    if ($mic) $mic.classList.add('unsupported');
  } else {
    let _recognition = null;
    let _voicePrefix = '';

    function startVoice() {
      if (_recognition) return;
      _voicePrefix = $input.value;
      _recognition = new SpeechRecognition();
      _recognition.continuous = true;
      _recognition.interimResults = true;
      _recognition.lang = 'en-US';
      _recognition.onresult = (ev) => {
        let transcript = '';
        for (let i = 0; i < ev.results.length; i++) {
          transcript += ev.results[i][0].transcript;
        }
        $input.value = _voicePrefix + (_voicePrefix && transcript ? ' ' : '') + transcript;
        autoResize();
        $input.dispatchEvent(new Event('input', { bubbles: true }));
      };
      _recognition.onerror = (ev) => {
        $mic.classList.remove('recording');
        if (ev.error === 'not-allowed') {
          const tab = activeTab();
          if (tab) appendStatus(tab, 'Microphone permission denied — allow it in browser settings.');
        }
        _recognition = null;
      };
      _recognition.onend = () => {
        $mic.classList.remove('recording');
        _recognition = null;
      };
      _recognition.start();
      $mic.classList.add('recording');
    }

    function stopVoice() {
      if (!_recognition) return;
      try { _recognition.stop(); } catch {}
      $mic.classList.remove('recording');
      _recognition = null;
    }

    $mic.addEventListener('mousedown', (e) => { e.preventDefault(); startVoice(); });
    $mic.addEventListener('mouseup', stopVoice);
    $mic.addEventListener('mouseleave', stopVoice);
    $mic.addEventListener('touchstart', (e) => { e.preventDefault(); startVoice(); });
    $mic.addEventListener('touchend', (e) => { e.preventDefault(); stopVoice(); });

    // Cleanup on tab deactivate or panel hide
    document.addEventListener('visibilitychange', () => { if (document.hidden) stopVoice(); });
  }

  // Context settings: the header cog and its popover (Compact lives there)
  initContextMenu();

  // Bar action buttons (quick skills)
  _panel.querySelector('#cp-action-changelog')?.addEventListener('click', () => {
    const tab = activeTab();
    if (!tab || !tab.ws || tab.ws.readyState !== WebSocket.OPEN) return;
    if (tab.running) return;
    const $input = _panel?.querySelector('#cp-input');
    if (!$input) return;
    $input.value = '/synabun changelog';
    autoResize();
    send();
  });

  // Schedule creator — opens a fresh tab and runs the lean /synabun schedule flow so
  // the user's current conversation is left untouched.
  _panel.querySelector('#cp-action-schedule')?.addEventListener('click', () => {
    sendToPanel('/synabun schedule', { newTab: true, tabLabel: 'Schedule', autoSubmit: true });
  });

  // Session selector
  const $sessBtn = _panel.querySelector('#cp-session-btn');
  const $sessMenu = _panel.querySelector('#cp-session-menu');
  const $sessLabel = _panel.querySelector('.cp-session-label');
  let _sessClickTimer = null;
  // The whole name as the chip's tooltip, for when the header shows only part of it. The label is
  // written from many places (switch, rename, title, reset), so it follows the label itself.
  const syncSessionTooltip = () => {
    if (!$sessLabel.querySelector('.cp-rename-input')) $sessBtn.title = $sessLabel.textContent;
  };
  syncSessionTooltip();
  new MutationObserver(syncSessionTooltip).observe($sessLabel, { childList: true, characterData: true, subtree: true });

  $sessBtn.addEventListener('click', (e) => {
    // Block menu toggle while rename input is active
    if ($sessLabel?.querySelector('.cp-rename-input')) return;
    // If the click landed on the label text, don't open the menu (label click triggers rename)
    if (e.target === $sessLabel || e.target.closest('.cp-session-label')) return;
    // Delay single-click to allow dblclick to cancel it
    if (_sessClickTimer) { clearTimeout(_sessClickTimer); _sessClickTimer = null; }
    _sessClickTimer = setTimeout(() => {
      _sessClickTimer = null;
      const isOpen = $sessMenu.classList.toggle('open');
      if (isOpen) renderSessionMenu();
    }, 220);
  });

  // Single-click on session label to rename directly
  $sessLabel?.addEventListener('click', (e) => {
    e.stopPropagation();
    if (_sessClickTimer) { clearTimeout(_sessClickTimer); _sessClickTimer = null; }
    $sessMenu.classList.remove('open');
    const tab = activeTab();
    renameSession(tab?.sessionId || null, $sessLabel.textContent);
  });
  // Prevent mousedown on label from triggering button focus shift while rename is active
  $sessLabel?.addEventListener('mousedown', (e) => {
    if ($sessLabel.querySelector('.cp-rename-input')) e.stopPropagation();
  });

  // Rename button (explicit pencil icon next to session label)
  const $renameBtn = _panel.querySelector('#cp-header-rename');
  // Prevent mousedown from blurring an active rename input before click fires
  $renameBtn?.addEventListener('mousedown', (e) => {
    if ($sessLabel?.querySelector('.cp-rename-input')) e.preventDefault();
  });
  $renameBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    if (_sessClickTimer) { clearTimeout(_sessClickTimer); _sessClickTimer = null; }
    $sessMenu.classList.remove('open');
    const tab = activeTab();
    renameSession(tab?.sessionId || null, $sessLabel.textContent);
  });
  document.addEventListener('click', (e) => {
    if (!e.target.closest('.cp-header')) $sessMenu?.classList.remove('open');
  });

  // Cost widget toggle
  const $cost = _panel.querySelector('#cp-cost');
  if ($cost) {
    $cost.style.cursor = 'pointer';
    $cost.addEventListener('click', () => emit('cost:toggle'));
  }

  const $recall = _panel.querySelector('#cp-recall');
  const $view = _panel.querySelector('#cp-view');
  ddSetup($project); ddSetup($model); ddSetup($branch); ddSetup($recall); ddSetup($view); ddSetup(_panel.querySelector('#cp-mode'));
  // Registered after ddSetup's toggle, so `open` already reflects this click.
  $model.addEventListener('click', (e) => {
    if (!e.target.closest('.cp-dd-item') && $model.classList.contains('open')) refreshModels();
  });
  loadRecallProfile();
  populateViewDropdown($view, activeTab());
  $project.addEventListener('change', () => {
    const val = ddGetValue($project);
    storage.setItem(STOR.project, val);
    const tab = activeTab();
    if (tab) {
      if (tab.project && tab.project !== val) recordHookEvent(tab, 'CwdChanged', val || '(none)');
      tab.project = val;
      saveTabs();
    }
    loadBranches(val);
    // Reset session when switching projects
    selectSession(null, 'New chat');
  });
  $model.addEventListener('change', () => {
    const val = ddGetValue($model);
    if (val) storage.setItem(STOR.defaultModel, val);
    else storage.removeItem(STOR.defaultModel);
    const tab = activeTab();
    if (!tab) return;
    if (val !== tab.model) {
      // The CLI's last report described the previous model: show the picked one's
      // window until the next result. A running turn finishes on the old model.
      tab.contextWindow = 0;
      if (tab.running) tab._modelChangedMidTurn = true;
    }
    tab.model = val;
    renderGauge(tab);
    saveTabs();
  });
  $branch.addEventListener('change', async () => {
    if (!ddGetValue($branch) || !ddGetValue($project)) return;
    try {
      await fetch('/api/terminal/checkout', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: ddGetValue($project), branch: ddGetValue($branch) }),
      });
    } catch {}
  });

  // ── Whiteboard "Send to Panel" — receive image via event bus ──
  on('wb:send-to-panel', ({ dataUrl }) => {
    if (!dataUrl) return;
    if (state.lastActivePanel !== 'claude' || isHostedSessionFocused()) return;
    if (!_visible) toggleClaudePanel();
    const tab = activeTab();
    if (!tab) return;
    const match = dataUrl.match(/^data:(image\/\w+);base64,(.+)$/);
    if (!match) return;
    const mediaType = match[1];
    const base64 = match[2];
    tab.attachedImages.push({ base64, mediaType });
    updateAttachBadge();
    addImagePreview(dataUrl, tab.attachedImages.length - 1);
    const $send = _panel?.querySelector('#cp-send');
    if ($send) $send.disabled = false;
  });

  // ── Plan editor — receive edited plan, show updated plan + re-prompt with action buttons ──
  on('plan-saved', ({ filePath, content, source, tabId } = {}) => {
    if (source && source !== 'claude') return;
    const tab = activeTab();
    if (!tab || (tabId && tab.id !== tabId)) return;
    const $msgs = tab.messagesEl;
    if (!$msgs) return;

    // Remove old post-plan action cards
    $msgs.querySelectorAll('.post-plan-card').forEach(el => {
      const msg = el.closest('.msg'); if (msg) msg.remove(); else el.remove();
    });

    // Store edited content for when user clicks "Continue with implementation"
    tab._editedPlanContent = content;
    tab._planContent = content;
    if (filePath) tab.planFilePath = filePath;

    // Render synthetic assistant message showing the updated plan
    const el = document.createElement('div');
    el.className = 'msg msg-assistant';
    const avatar = document.createElement('div');
    avatar.className = 'msg-avatar';
    avatar.innerHTML = CLAUDE_ICON;
    el.appendChild(avatar);
    const wrap = document.createElement('div');
    wrap.className = 'msg-content';
    const body = document.createElement('div');
    body.className = 'msg-body';
    body._rawMd = content;
    body.innerHTML = md(content);
    wrap.appendChild(body);
    el.appendChild(wrap);
    $msgs.appendChild(el);

    // Re-render post-plan card with 3 buttons (Implement / Compact / Edit)
    renderPostPlanActions(tab, 'PLAN UPDATED');
    scrollEnd();
  });

  on('changelog-saved', ({ content }) => {
    const tab = activeTab();
    if (!tab || !tab.ws || tab.ws.readyState !== WebSocket.OPEN) return;

    // Send edited changelog content back as the AskUserQuestion answer
    if (tab._changelogAsk) {
      const { questions, questionText } = tab._changelogAsk;
      tab._changelogAsk = null;
      const answers = {};
      answers[questionText] = `Edit first — here are the edited entries:\n\n${content}`;
      sendAskAnswer(tab, questions, answers);
    } else {
      // Fallback: send as a regular message if ask context was lost
      const $input = _panel?.querySelector('#cp-input');
      if ($input) {
        $input.value = `The user has edited the changelog entries. Here are the updated entries:\n\n${content}\n\nWrite these entries to CHANGELOG.md.`;
        send();
      }
    }
  });

  // ── Edit cancelled — re-enable options when editor closed without saving ──
  on('plan-edit-cancelled', ({ source, tabId } = {}) => {
    if (source && source !== 'claude') return;
    const tab = activeTab();
    if (!tab || (tabId && tab.id !== tabId)) return;
    renderPostPlanActions(tab, tab._editedPlanContent ? 'PLAN UPDATED' : 'PLAN COMPLETE');
  });

  on('changelog-edit-cancelled', () => {
    const tab = activeTab();
    if (!tab) return;
    tab._changelogAsk = null;
    // Re-enable all ask option buttons in the last ask card
    const askCards = tab.messagesEl?.querySelectorAll('.ask-options');
    if (askCards?.length) {
      const lastAsk = askCards[askCards.length - 1];
      lastAsk.querySelectorAll('.ask-option').forEach(b => {
        b.disabled = false;
        b.classList.remove('selected');
      });
    }
  });
}

// Side panel browser launch removed — all automations use floating browsers only.

// Show panel without toggling it closed (used by notification click-through)
on('claude-panel:show', async (data) => {
  if (!_visible) await toggleClaudePanel();
  if (data?.tabId) {
    const idx = _tabs.findIndex(t => t.id === data.tabId || t.sessionId === data.tabId);
    if (idx >= 0 && idx !== _activeTabIdx) switchTab(idx);
  }
});

export function initClaudePanel() {
  // Placeholder — panel is lazy-initialized on first toggleClaudePanel().
  // Event listeners that must work before first toggle are registered at module level above.
}
