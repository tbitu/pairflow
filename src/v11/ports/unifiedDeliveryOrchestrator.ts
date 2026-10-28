import type { UnifiedDeliveryOrchestrator } from "../shared/delivery/unifiedDeliveryOrchestrator.js";

export type {
  UnifiedDeliveryOrchestrator,
  StartupStrategy,
  CleanupPolicy,
  ConvergencePolicy,
  DeliveryResult
} from "../shared/delivery/unifiedDeliveryOrchestrator.js";

/**
 * Port: Dependency injection interface for UnifiedDeliveryOrchestrator.
 *
 * Implementations:
 * - `src/v11/infrastructure/channel/headless/headlessDelivery.ts`: Headless implementation
 */
export interface UnifiedDeliveryOrchestratorPort {
  deliverToRole: UnifiedDeliveryOrchestrator["deliverToRole"];
}
