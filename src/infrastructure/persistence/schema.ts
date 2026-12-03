import { index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

export const auditEntries = sqliteTable(
  "audit_entries",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    entityType: text("entity_type").notNull(),
    entityId: text("entity_id").notNull(),
    action: text("action").notNull(),
    summary: text("summary").notNull(),
    changes: text("changes").notNull(),
    actor: text("actor").notNull(),
    occurredAt: text("occurred_at").notNull(),
  },
  (t) => [index("ix_audit_entries_entity").on(t.entityType, t.entityId), index("ix_audit_entries_occurred_at").on(t.occurredAt)],
);

const catalogColumns = () => ({
  id: integer("id").primaryKey({ autoIncrement: true }),
  version: integer("version").notNull(),
  code: text("code").notNull(),
  name: text("name").notNull(),
  isActive: integer("is_active", { mode: "boolean" }).notNull(),
});

export const departments = sqliteTable("departments", catalogColumns(), (t) => [uniqueIndex("ux_departments_code").on(t.code)]);

export const recordTypes = sqliteTable(
  "record_types",
  {
    ...catalogColumns(),
    retentionMonths: integer("retention_months").notNull(),
    trigger: text("trigger").notNull(),
  },
  (t) => [uniqueIndex("ux_record_types_code").on(t.code)],
);

export const records = sqliteTable(
  "records",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    version: integer("version").notNull(),
    number: text("number").notNull(),
    title: text("title").notNull(),
    location: text("location"),
    createdOn: text("created_on").notNull(),
    departmentId: integer("department_id")
      .notNull()
      .references(() => departments.id),
    recordTypeId: integer("record_type_id")
      .notNull()
      .references(() => recordTypes.id),
    closedOn: text("closed_on"),
    closingEvent: text("closing_event"),
    disposalDate: text("disposal_date"),
    status: text("status").notNull(),
    eligibleOn: text("eligible_on"),
    disposedOn: text("disposed_on"),
    certificateNumber: text("certificate_number"),
    registeredOn: text("registered_on").notNull(),
    registeredBy: text("registered_by").notNull(),
  },
  (t) => [
    uniqueIndex("ux_records_number").on(t.number),
    index("ix_records_disposal").on(t.status, t.disposalDate),
    index("ix_records_type").on(t.recordTypeId),
  ],
);

export const legalHolds = sqliteTable(
  "legal_holds",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    version: integer("version").notNull(),
    number: text("number").notNull(),
    recordId: integer("record_id").references(() => records.id),
    recordTypeId: integer("record_type_id").references(() => recordTypes.id),
    reason: text("reason").notNull(),
    status: text("status").notNull(),
    appliedOn: text("applied_on").notNull(),
    appliedBy: text("applied_by").notNull(),
    releasedOn: text("released_on"),
    releasedBy: text("released_by"),
    releaseReason: text("release_reason"),
  },
  (t) => [
    uniqueIndex("ux_legal_holds_number").on(t.number),
    index("ix_legal_holds_record").on(t.recordId),
    index("ix_legal_holds_type").on(t.recordTypeId),
  ],
);

export const disposals = sqliteTable(
  "disposals",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    version: integer("version").notNull(),
    number: text("number").notNull(),
    status: text("status").notNull(),
    comment: text("comment"),
    requestedOn: text("requested_on").notNull(),
    requestedBy: text("requested_by").notNull(),
    decidedOn: text("decided_on"),
    decidedBy: text("decided_by"),
    rejectionReason: text("rejection_reason"),
    completedOn: text("completed_on"),
    completedBy: text("completed_by"),
    method: text("method"),
  },
  (t) => [uniqueIndex("ux_disposals_number").on(t.number)],
);

export const disposalItems = sqliteTable(
  "disposal_items",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    disposalId: integer("disposal_id")
      .notNull()
      .references(() => disposals.id),
    recordId: integer("record_id")
      .notNull()
      .references(() => records.id),
  },
  (t) => [uniqueIndex("ux_disposal_items").on(t.disposalId, t.recordId), index("ix_disposal_items_record").on(t.recordId)],
);

export const certificateEntries = sqliteTable(
  "certificate_entries",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    disposalId: integer("disposal_id")
      .notNull()
      .references(() => disposals.id),
    number: text("number").notNull(),
    recordId: integer("record_id")
      .notNull()
      .references(() => records.id),
    recordNumber: text("record_number").notNull(),
    title: text("title").notNull(),
    recordType: text("record_type").notNull(),
    department: text("department").notNull(),
    createdOn: text("created_on").notNull(),
    disposalDate: text("disposal_date"),
  },
  (t) => [uniqueIndex("ux_certificate_entries_record").on(t.recordId), index("ix_certificate_entries_disposal").on(t.disposalId)],
);
