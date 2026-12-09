import type { DmsPendingOrder } from '../components/PreDeliveryTab/PreDeliveryTab';
import type { FomsEndorsementItem, FomsOverdueAlertItem } from '../components/FomsFinancialMetrics/types';
import type { LiquidationTaskItem } from '../components/LiquidationCorrections/types';
import type { FomsClientAccount } from '../components/ClientManagement/types';

export type TaskCreationIntegrationContext =
    | {
          source: 'dms_pre_delivery';
          order: DmsPendingOrder;
      }
    | {
          source: 'foms_endorsement';
          item: FomsEndorsementItem;
      }
    | {
          source: 'foms_liquidation';
          item: LiquidationTaskItem;
      }
    | {
          source: 'foms_client';
          client: FomsClientAccount;
          availableClients?: FomsClientAccount[];
      }
    | {
          source: 'foms_collection';
          item: FomsOverdueAlertItem;
      };
