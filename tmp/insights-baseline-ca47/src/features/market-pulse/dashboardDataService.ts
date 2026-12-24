import { createDashboardFixture } from './dashboardFixtures';
import type { DashboardSnapshot } from './marketTypes';

export interface DashboardDataService {
  loadSnapshot(): Promise<DashboardSnapshot>;
}

export const dashboardDataService: DashboardDataService = {
  async loadSnapshot() {
    await new Promise<void>((resolve) => setTimeout(resolve, 260));
    return createDashboardFixture();
  },
};
