import { AuditService } from "./audit/audit-service.js";
import { departmentService, recordTypeService } from "./catalog/catalog-service.js";
import { DisposalService } from "./disposals/disposal-service.js";
import { HoldService } from "./holds/hold-service.js";
import { RecordService } from "./records/record-service.js";
import { ReportService } from "./reports/report-service.js";
import type { AppUnitOfWork, Repositories } from "./repositories.js";

export interface Services {
  departments: ReturnType<typeof departmentService>;
  recordTypes: ReturnType<typeof recordTypeService>;
  records: RecordService;
  holds: HoldService;
  disposals: DisposalService;
  reports: ReportService;
  audit: AuditService<Repositories>;
}

export function createServices(uow: AppUnitOfWork): Services {
  return {
    departments: departmentService(uow),
    recordTypes: recordTypeService(uow),
    records: new RecordService(uow),
    holds: new HoldService(uow),
    disposals: new DisposalService(uow),
    reports: new ReportService(uow),
    audit: new AuditService(uow),
  };
}
