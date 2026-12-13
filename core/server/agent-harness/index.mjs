/**
 * Kuro Hub Core Agent Harness — Microkernel Facade
 */

export {
  HARNESS_EVENTS,
  createHarnessEvent,
  createHarnessEventBus,
  makeHarnessId,
  projectHarnessEventToTrace,
} from './events.mjs';

export {
  ApprovalGate,
  SteeringQueue,
  defaultApprovalGate,
  formatSteeringInjectionMessage,
} from './steering-queue.mjs';

export {
  assembleCacheFriendlyMessages,
  clipToolOutputForContext,
} from './prompt-cache.mjs';

export {
  compactMessagesIfNeeded,
  estimateMessagesTokens,
  estimateTextTokens,
} from './compaction.mjs';

export {
  createDangerousCommandGuardHook,
  createHookPipeline,
  createSecretRedactionHook,
} from './hooks.mjs';

export {
  createMcpClientManager,
  parseQualifiedMcpToolName,
  qualifyMcpToolName,
} from './mcp-client.mjs';

export {
  DEFAULT_DEFERRED_THRESHOLD,
  TOOL_CALL_NAME,
  TOOL_CALL_OPENAI_DEF,
  TOOL_SEARCH_NAME,
  TOOL_SEARCH_OPENAI_DEF,
  createDeferredToolRegistry,
} from './tool-search.mjs';

export {
  DEFAULT_MAX_LOOP_ROUNDS,
  DEFAULT_MAX_STEERING_FOLLOWUPS,
  DEFAULT_REPEAT_GUARD_LIMIT,
  mergeUsageTotals,
  runAgentLoop,
} from './agent-loop.mjs';

export {
  DSH_DELEGATE_TOOL_DEF,
  DSH_DELEGATE_TOOL_NAME,
  consumeDshTaskExecution,
  createBuiltinLoopRuntime,
  createDshWorkerRuntime,
  createLocalAcpRuntime,
  createRuntimeRegistry,
  executeDshDelegateTool,
  isDshDelegateToolName,
} from './runtimes.mjs';
