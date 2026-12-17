# GeniCRM Elite Upgrade Spec (English summary of the owner's brief)

Core principle: build on the existing product, preserve what works (data, workflows, design system), connect everything, make each major feature customizable, reliable and extensible. Reuse shared services (relationship engine, activity timeline, action menu, search, document viewer, notifications, automation engine, integration connector framework, permission system). DB changes only through new migrations in supabase/migrations (idempotent, numbered after the last). Nothing is simulated: if a credential is missing show a "Setup required" card naming the variable (see docs/SETUP.md convention). Secrets are only read server-side from process.env per request. Human images only where people/avatars are visually required.

Reference files (read all): docs/reference/chat-ui.txt (AI chat UI: rail/tool-trace/markdown/streaming), kanban.txt (drag Kanban board), analytics.txt (finance bento widgets), calendar.txt (event calendar, uses @base-ui/react + date-fns; its sub-utils files are not provided, so implement the needed utils/types yourself or build an equivalent month/week/day/agenda calendar), task.txt (task detail/creation view).

## 1 Customizable navbar/sidebar
Rename, drag-drop reorder, hide/show, shortcuts to supported modules, groups/sections, per-user persistence (account/workspace), reset to default.

## 2 Flexible views
Table, List, Kanban, Card, Gallery, but only the relevant ones per module (Deals: Kanban; Documents: Gallery/List...). Customize: show/hide fields, reorder columns, drag fields, inline edit, filters, sorting, grouping, saved views, quick preview, mentions + image attachments, hover details, quick actions. Persist layouts/saved views.

## 3 Favicon fetcher
Reusable component for every website URL field: enter URL -> fetch favicon automatically (server-side proxy), fallback default globe icon, manual override.

## 4 Context-aware three-dot actions menu
Groups: Create (contract, payment link, quote, invoice, WhatsApp message); Tasks & Communication (note, email, call, task, meeting); Log activities (SMS, WhatsApp, LinkedIn message, call, meeting, email, postal mail); Engagement (enroll in sequence, engage on LinkedIn); search box. Per-module defaults (Contact: call/WhatsApp/email/meeting; Invoice: payment link/invoice/payment tracking; Deal: quote/contract/task/meeting). User can enable/disable, select, reorder, pin most used, restore defaults. Registry-driven so new actions need no per-module code.

## 5 Unified records + relationship detail pages
Contacts, Companies, Deals each get a detail page: info, website, associated records (contacts<->companies many-to-many, company->deals, deals->contacts/companies), products, notes, tasks, emails, WhatsApp, calls, meetings, quotes, contracts, invoices, payments, documents, tickets, full activity timeline. Linked records clickable; reuse records instead of duplicating. Quick actions on the page (call, email, WhatsApp, invoice, payment link, quote, contract, meeting, note, task) auto-link the current record.

## 6 Custom Page builder
Existing detail layout stays as "Default Page" untouched. Users create multiple Custom Pages per module (Contacts/Companies/Deals): choose fields, drag-drop, sections, name, save; edit/duplicate/rename/delete; switch between Default and custom; choose preferred default. Bound to real fields: values load from the record and edits write back to the original record.

## 7 Products, payments, billing
Products (name, description, price) linked to companies/deals; payment links and payment tracking with status; invoices (create/edit/send, line items, Paid/Unpaid/Pending/Overdue, status updates on payment); quotes (convert to invoice); contracts (status, attach). All linked to contact/company/deal.

## 8 Calendly-style booking
Availability (days, hours, custom slots, durations, breaks/buffer, min notice, max window, meeting types); shareable public booking link per user/meeting type; client picks date/time in own timezone, enters details, confirms; creates CRM meeting linked to contact/company/deal; double-booking prevention; calendar-sync busy blocking; email confirmation; reschedule/cancel; reminders; booking history (upcoming/completed/cancelled).

## 9 Document management
Upload/download, rename, delete, folders, search/filters, metadata, attach to contacts/companies/deals, invoice/contract docs surface on related records. Universal viewer: PDF, images, Word, Excel, text; clear download fallback otherwise.

## 10 Support: Zendesk + native tickets
Option A Zendesk connection (tickets + customer info). Option B native ticketing (create, assign agents, categories, priority, Open/Pending/In Progress/Resolved, conversation, internal notes, attachments, filters/search, response tracking, history). Choose Zendesk only / native only / both with configurable sync rules (no duplicates/conflicts). Tickets auto-link to contact and company.

## 11 Email + form automation
Per-module email auto-replies with per-module templates (create/edit/select, dynamic fields: contact name, company, email, deal, assigned member, enable/disable). Form submission: save to CRM, match existing contact (update) or create, avoid duplicates, link company/deal, create follow-up task, send confirmation email, keep history. WhatsApp automation (module-specific replies/templates, form-triggered replies, trigger rules, delivery status/history) activates only after WhatsApp is connected; email and WhatsApp configured independently.

## 12 Zoom + Google Meet
Create meetings (title, description, date/time, duration, one-time/recurring, participants, provider, generated link, ID/passcode), calendar invites + email invitations + reminders, link to CRM record; list upcoming/edit/reschedule/cancel/history; booking system generates provider link in confirmation email.

## 13 Advanced analytics
CRM, Sales, Financial, Communication, Support, Automation analytics. Customizable dashboard: add/remove widgets, charts/tables, filters, date ranges, cross-module comparison, custom reports, personal and team dashboards. Clear metric definitions.

## 14 Integrations framework
Modular connector architecture: Email providers, WhatsApp Business, Google Calendar, Zoom, Google Meet, Zendesk, payment providers, future. Per integration: connect, auth, status, config, permissions, sync prefs, error notifications, reconnect, disconnect (disconnect must not delete existing CRM data).

## 15 Smart protection
Normal actions: no confirmation. Sensitive (bulk delete, permanent delete of important records, modifying paid invoices, bulk email/WhatsApp, financial changes, permission changes, large export, disconnecting integrations): permission checks + confirmation with impact summary, extra confirmation for permanent delete, soft-delete + recovery, undo where possible, unusual-activity warnings, admin notifications, audit log for important changes.

## Upgrade list
1. AI Chat UI/UX from chat-ui.txt as primary design reference, integrated into existing Geni assistant without breaking it.
2. Advanced Analytics widgets (from analytics.txt) under a new "Advanced Analytics" category in Edit Dashboard: preview, select, apply individually; positioning, resizing, rearranging, removal.
3. WhatsApp Embedded Signup (Meta): "Connect WhatsApp" button, Meta login via FB JS SDK, exchange code server-side, store credentials securely, subscribe webhooks, send/receive messages, templates, media, delivery statuses; billing stays with the customer's Meta billing; no manual API-key copying as primary flow.
4. Task system + Calendar + Kanban from task.txt, calendar.txt, kanban.txt; keep tasks, events and kanban records synchronized (single data source).
