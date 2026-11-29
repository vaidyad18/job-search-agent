import { dashboardRepository } from '../../repositories/dashboardRepository.js';

export const dashboardService = {
  summary: () => dashboardRepository.summaryCounts(),
};
