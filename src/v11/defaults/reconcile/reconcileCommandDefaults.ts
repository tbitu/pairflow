import { persistPassValidationRecoveryMarker } from "../../infrastructure/artifact/validation/passValidationRecoveryMarker.js";
import {
  readRuntimeSessionsRegistry,
  removeRuntimeSessions
} from "../../infrastructure/executor/sessionRuntime/runtimeSessionsRegistry.js";
import { readStateSnapshot } from "../../infrastructure/state/stateStore.js";
import { resolveRepoPath } from "../../infrastructure/executor/workspace/repoResolution.js";
import type {
  ReconcileRuntimeSessionsDefaultDependencies,
  TmuxSessionLivenessProbe
} from "../../application/reconcile/reconcileCommandContract.js";

export const isTmuxSessionAliveDefault: TmuxSessionLivenessProbe = (
  sessionName: string
): Promise<boolean> => {
  void sessionName;
  return Promise.resolve(false);
};

export const reconcileRuntimeSessionsDefaultDependencies = {
  isTmuxSessionAlive: isTmuxSessionAliveDefault,
  persistPassValidationRecoveryMarker,
  readRuntimeSessionsRegistry,
  readStateSnapshot,
  removeRuntimeSessions,
  resolveRepoPath
} as const satisfies ReconcileRuntimeSessionsDefaultDependencies;
