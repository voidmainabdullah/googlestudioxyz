/** A real long brief that used to be answered "I could not tell which workflow you mean. There are none yet." */
export const WHITELABEL_CRM_PROMPT = `# Build a Complete White-Label Sales & Campaign Management CRM

Act as a senior CRM architect, sales operations specialist, data architect, and automation engineer.

Build a complete, production-ready **White-Label Sales & Campaign Management CRM** inside my current workspace.

Do not just explain, suggest, or design the CRM. Actually create the objects, fields, relationships, forms, views, pipelines, dashboards, calculations, data flows, and automation configurations using the available CRM building capabilities.

Do not generate application code or create a separate application. Use the native CRM modules and configuration capabilities.

## 1. CRM OBJECTS & MODULES

### A. Companies
- Company Name
- Company Type
- Industry
- Website
- Company Status
- Total Deals
- Total Revenue
- Active Campaigns

### B. Contacts
- First Name
- Last Name
- Email
- Company
- Contact Status
- Next Follow-up

### C. Leads
- Lead Name
- Email
- Company
- Lead Source
- Lead Status
- Lead Score
- Campaign
- Estimated Deal Value

### D. Deals
- Deal Name
- Associated Company
- Deal Value
- Deal Stage
- Probability
- Weighted Revenue
- Deal Owner
- Deal Status

### E. Campaigns
- Campaign Name
- Campaign Status
- Budget
- Actual Spend
- Generated Leads
- Revenue Generated
- ROI

## 2. FIELD-TO-FIELD RELATIONSHIPS — CRITICAL

Implement a real field-level Data Flow Engine.

| Source Object.Field | Target Object.Field | Behavior |
|---|---|---|
| Leads.Lead Status | Contacts.Contact Status | Map corresponding status |
| Deals.Deal Stage | Deals.Deal Status | Map stage to open/won/lost |
| Campaigns.Actual Spend | Campaigns.ROI | Recalculate ROI |

### Field Data Flow Requirements

1. Allow source and target fields to be selected independently.
2. Support conditional synchronization.
3. Prevent infinite update loops and circular dependencies.
4. Preserve field history and previous values.
5. Support rollback and restoration of previous values.

## 3. SALES PIPELINE

1. New Lead
2. Contacted
3. Qualified
4. Proposal Sent
5. Negotiation
6. Closed Won
7. Closed Lost

## 6. CALCULATIONS & FORMULAS

- Weighted Revenue = Deal Value × Probability
- Campaign ROI = ((Revenue Generated - Actual Spend) / Actual Spend) × 100

## 7. AUTOMATIONS

1. New lead → assign salesperson.
2. Overdue task → notify assigned employee.
3. Lead not contacted for several days → create follow-up task.

Keep automations disabled by default. Do not execute external actions or send real emails without explicit approval.

## 9. DATA INTEGRITY & SECURITY

- Prevent duplicate records where appropriate.
- Never overwrite unrelated data.

## 10. EXECUTION & VERIFICATION

### Final Testing

Run realistic test scenarios:

**Test A — Lead Synchronization**
Create a Lead, associate a Company and Contact, then change the Lead's company and verify the configured relationships.

**Test D — Field-to-Field Data Flow**
Change a source field and verify that its connected target field is actually updated in the database.

**Test F — History & Rollback**
Change a field multiple times, inspect its history and verify rollback functionality.

### Final Instructions

- Do not stop after creating objects.
- Do not create duplicate objects or fields.
- Do not silently skip unsupported requirements.
- Preserve existing workspace data.

**The goal is a fully interconnected, operational White-Label Sales & Campaign CRM, where data flows intelligently across objects and fields rather than existing as isolated records.**`
