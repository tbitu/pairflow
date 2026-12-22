import { emitBubbleNotification } from "../../infrastructure/channel/notifications.js";
import { emitDeliveryNotificationAck } from "../../infrastructure/channel/headless/headlessDelivery.js";
import { appendWatchdogTrace } from "../../infrastructure/artifact/watchdog/watchdogTraceStore.js";
import {
  readStateSnapshot,
  writeStateSnapshot
} from "../../infrastructure/state/stateStore.js";
import { appendProtocolEnvelope } from "../../infrastructure/artifact/transcript/transcriptStore.js";
import { resolveBubbleById } from "../../infrastructure/executor/workspace/bubbleLookup.js";
import { readRuntimeSessionsRegistry } from "../runtimeSessions/runtimeSessionsDefaults.js";
const sendAndSubmitTmuxPaneMessage = () => Promise.resolve();
const retryStuckAgentInput = () => Promise.resolve({ retried: false });
const runTmux = () => Promise.resolve({ stdout: "", stderr: "", exitCode: 0 });
import {
  readWatchdogPaneActivity,
  writeWatchdogPaneActivity
} from "./watchdogPaneActivityDefaults.js";
import { restartBubble } from "../../application/restart/restartCommandApi.js";
import { restartBubbleDependencyDefaults } from "../restart/restartCommandDefaults.js";
import type { RestartBubbleInput } from "../../application/restart/restartCommandContract.js";

export const watchdogCommandDefaults = {
  appendProtocolEnvelope,
  appendWatchdogTrace,
  emitBubbleNotification,
  emitDeliveryNotificationAck,
  retryStuckAgentInput,
  sendAndSubmitTmuxPaneMessage,
  readStateSnapshot,
  readRuntimeSessionsRegistry,
  readWatchdogPaneActivity,
  resolveBubbleById,
  runTmux,
  writeStateSnapshot,
  writeWatchdogPaneActivity,
  restartBubble: (input: RestartBubbleInput) => restartBubble(input, restartBubbleDependencyDefaults)
} as const;
