import {
  emitDeliveryNotificationAck,
  refreshReviewerContext,
  resolveDeliveryMessageRef
} from "../../infrastructure/channel/headless/headlessDelivery.js";
import {
  readReviewerBriefArtifact,
  readReviewerFocusArtifact
} from "../../infrastructure/artifact/reviewer/reviewerBriefArtifacts.js";
import {
  resolveReviewerTestExecutionDirectiveFromArtifact,
  verifyImplementerTestEvidence,
  writeReviewerTestEvidenceArtifact
} from "./reviewerTestEvidenceDefaults.js";

export const reviewerDeliveryDefaults = {
  emitDeliveryNotificationAck,
  readReviewerBriefArtifact,
  readReviewerFocusArtifact,
  resolveReviewerTestExecutionDirectiveFromArtifact,
  refreshReviewerContext,
  resolveDeliveryMessageRef,
  verifyImplementerTestEvidence,
  writeReviewerTestEvidenceArtifact
} as const;
